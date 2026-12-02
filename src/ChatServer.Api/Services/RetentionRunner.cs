using ChatServer.Api.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;

namespace ChatServer.Api.Services;

public sealed record TenantRetentionReport(
    int TenantId, int RetentionDays, DateTime CutoffUtc,
    int UserMessages, int GroupMessages, int OfflineMessages, int AttachmentsExpired);

public sealed record CdnReport(int Deleted, int Failed, int Pending, bool Configured);

public sealed record RetentionReport(
    bool DryRun, bool Skipped, string? SkipReason, DateTime StartedAt, DateTime FinishedAt,
    List<TenantRetentionReport> Tenants, CdnReport? Cdn);

public sealed class RetentionRunner(
    ChatDbContext db, IConfiguration config, ICdnClient cdn,
    IOptions<RetentionOptions> retention, IOptions<ChatOptions> chat, ILogger<RetentionRunner> log)
{
    private const string LockName = "chatserver-retention";

    public async Task<RetentionReport> RunAsync(bool dryRun, int? onlyTenantId, CancellationToken ct)
    {
        var started = DateTime.UtcNow;
        var cs = config.GetConnectionString("ChatDb")
                 ?? throw new InvalidOperationException("ConnectionStrings:ChatDb is not configured");

        await using var conn = new NpgsqlConnection(cs);
        await conn.OpenAsync(ct);

        if (!await TryLockAsync(conn, ct))
            return new RetentionReport(dryRun, true, "another instance is running", started, DateTime.UtcNow, [], null);

        try
        {
            var tenants = await db.Tenants.AsNoTracking()
                .Where(t => onlyTenantId == null || t.Id == onlyTenantId)
                .OrderBy(t => t.Id).ToListAsync(ct);

            var reports = new List<TenantRetentionReport>();
            foreach (var t in tenants)
            {
                ct.ThrowIfCancellationRequested();
                reports.Add(await RunTenantAsync(conn, t, started, dryRun, ct));
            }

            var cdnReport = dryRun ? null : await ProcessCdnAsync(started, ct);
            return new RetentionReport(dryRun, false, null, started, DateTime.UtcNow, reports, cdnReport);
        }
        finally
        {
            await ReleaseLockAsync(conn);
        }
    }

    private async Task<TenantRetentionReport> RunTenantAsync(
        NpgsqlConnection conn, Tenant tenant, DateTime now, bool dryRun, CancellationToken ct)
    {
        var cutoff = now.AddDays(-tenant.RetentionDays);
        var cutoffMicros = (cutoff - DateTime.UnixEpoch).Ticks / 10;
        var batch = retention.Value.BatchSize;

        var userMessages = await ExecuteBatchedAsync(conn, "archive", "id",
            "username LIKE @pattern AND \"timestamp\" < @cutoff",
            p => { p.AddWithValue("@pattern", $"t{tenant.Id}u%"); p.AddWithValue("@cutoff", cutoffMicros); },
            batch, dryRun, ct);

        var muc = chat.Value.MucDomain;
        var rooms = await db.Groups.AsNoTracking()
            .Where(g => g.TenantId == tenant.Id).Select(g => g.RoomName).ToListAsync(ct);
        var groupMessages = 0;
        foreach (var chunk in rooms.Chunk(200))
        {
            var names = chunk.Select(r => $"{r}@{muc}").ToArray();
            var inList = string.Join(",", names.Select((_, i) => $"@r{i}"));
            groupMessages += await ExecuteBatchedAsync(conn, "archive", "id",
                $"username IN ({inList}) AND \"timestamp\" < @cutoff",
                p =>
                {
                    for (var i = 0; i < names.Length; i++) p.AddWithValue($"@r{i}", names[i]);
                    p.AddWithValue("@cutoff", cutoffMicros);
                },
                batch, dryRun, ct);
        }

        var offline = await ExecuteBatchedAsync(conn, "spool", "seq",
            "username LIKE @pattern AND created_at < now() - make_interval(days => @days)",
            p => { p.AddWithValue("@pattern", $"t{tenant.Id}u%"); p.AddWithValue("@days", tenant.RetentionDays); },
            batch, dryRun, ct);

        var expiredQuery = db.Attachments.Where(a =>
            a.TenantId == tenant.Id && a.ExpiredAt == null && a.CreatedAt < cutoff);
        var attachments = dryRun
            ? await expiredQuery.CountAsync(ct)
            : await expiredQuery.ExecuteUpdateAsync(s => s.SetProperty(a => a.ExpiredAt, now), ct);

        if (!dryRun)
            log.LogInformation(
                "retention tenant {Tenant}: {Days}d, user={User} group={Group} offline={Offline} attachments={Att}",
                tenant.Id, tenant.RetentionDays, userMessages, groupMessages, offline, attachments);

        return new TenantRetentionReport(tenant.Id, tenant.RetentionDays, cutoff,
            userMessages, groupMessages, offline, attachments);
    }

    private static async Task<int> ExecuteBatchedAsync(
        NpgsqlConnection conn, string table, string keyColumn, string where,
        Action<NpgsqlParameterCollection> addParams, int batch, bool dryRun, CancellationToken ct)
    {
        if (dryRun)
        {
            await using var count = new NpgsqlCommand($"SELECT COUNT(*) FROM {table} WHERE {where}", conn);
            addParams(count.Parameters);
            return Convert.ToInt32(await count.ExecuteScalarAsync(ct));
        }

        var total = 0;
        while (true)
        {
            await using var del = new NpgsqlCommand(
                $"DELETE FROM {table} WHERE {keyColumn} IN (SELECT {keyColumn} FROM {table} WHERE {where} LIMIT @batch)", conn);
            del.Parameters.AddWithValue("@batch", batch);
            addParams(del.Parameters);
            var affected = await del.ExecuteNonQueryAsync(ct);
            total += affected;
            if (affected < batch) return total;
        }
    }

    private async Task<CdnReport> ProcessCdnAsync(DateTime now, CancellationToken ct)
    {
        var o = retention.Value;
        var items = await db.Attachments
            .Where(a => a.ExpiredAt != null && a.DeletedAt == null && a.DeleteAttempts < o.CdnMaxAttempts)
            .OrderBy(a => a.ExpiredAt).Take(o.CdnBatchSize).ToListAsync(ct);

        int deleted = 0, failed = 0;
        var configured = true;
        foreach (var a in items)
        {
            var (result, error) = await cdn.DeleteAsync(a.Path, ct);
            if (result == CdnDeleteResult.NotConfigured)
            {
                configured = false;
                break;
            }
            if (result == CdnDeleteResult.Deleted)
            {
                a.DeletedAt = now;
                a.LastError = null;
                deleted++;
            }
            else
            {
                a.DeleteAttempts++;
                a.LastError = error is { Length: > 500 } ? error[..500] : error;
                failed++;
            }
        }
        await db.SaveChangesAsync(ct);

        var pending = await db.Attachments.CountAsync(a => a.ExpiredAt != null && a.DeletedAt == null, ct);
        return new CdnReport(deleted, failed, pending, configured);
    }

    private static async Task<bool> TryLockAsync(NpgsqlConnection conn, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand("SELECT pg_try_advisory_lock(hashtext(@name))", conn);
        cmd.Parameters.AddWithValue("@name", LockName);
        return (bool)(await cmd.ExecuteScalarAsync(ct))!;
    }

    private static async Task ReleaseLockAsync(NpgsqlConnection conn)
    {
        try
        {
            await using var cmd = new NpgsqlCommand("SELECT pg_advisory_unlock(hashtext(@name))", conn);
            cmd.Parameters.AddWithValue("@name", LockName);
            await cmd.ExecuteScalarAsync();
        }
        catch
        {
        }
    }
}

public sealed class RetentionBackgroundService(
    IServiceScopeFactory scopes, IOptions<RetentionOptions> options, ILogger<RetentionBackgroundService> log)
    : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        var o = options.Value;
        if (!o.Enabled) return;
        if (!TimeSpan.TryParse(o.RunAtUtc, out var runAt)) runAt = TimeSpan.FromHours(2);

        while (!ct.IsCancellationRequested)
        {
            var now = DateTime.UtcNow;
            var next = now.Date + runAt;
            if (next <= now) next = next.AddDays(1);

            try
            {
                await Task.Delay(next - now, ct);
            }
            catch (OperationCanceledException)
            {
                return;
            }

            try
            {
                using var scope = scopes.CreateScope();
                var report = await scope.ServiceProvider.GetRequiredService<RetentionRunner>().RunAsync(false, null, ct);
                log.LogInformation("retention run finished: skipped={Skipped} tenants={Count}", report.Skipped, report.Tenants.Count);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                log.LogError(ex, "retention run failed");
            }
        }
    }
}

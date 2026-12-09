using System.Text.RegularExpressions;
using ChatServer.Api.Data;
using ChatServer.Api.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Endpoints;

/// <summary>
/// Yönetim ekranı (Studio) için tenant ayarları, bağlı kullanıcılar, oturum düşürme ve engelleme.
/// /admin grubunun altında çalışır (X-Admin-Key). Tenant yetkisini çağıran (Studio API) denetler.
/// </summary>
public static partial class TenantAdminEndpoints
{
    public static void Map(RouteGroupBuilder g)
    {
        g.MapGet("/tenants", ListTenants);
        g.MapGet("/tenants/{tenantId:int}/settings", GetSettings);
        g.MapPut("/tenants/{tenantId:int}/settings", PutSettings);
        g.MapGet("/tenants/{tenantId:int}/sessions", Sessions);
        g.MapGet("/tenants/{tenantId:int}/users", Users);
        g.MapPost("/tenants/{tenantId:int}/users/{userId:int}/kick", Kick);
        g.MapPost("/tenants/{tenantId:int}/users/{userId:int}/block", Block);
        g.MapPost("/tenants/{tenantId:int}/users/{userId:int}/unblock", Unblock);
        SupportAdminEndpoints.Map(g);
    }

    [GeneratedRegex(@"^t(\d+)u(\d+)$")]
    private static partial Regex LocalPattern();

    /// <summary>Bağlı oturumları tenant → kullanıcı → oturumlar olarak gruplar (Repzone dışı hesaplar ve destek hesabı atlanır).</summary>
    internal static Dictionary<int, Dictionary<int, List<ConnectedSession>>> ByTenant(List<ConnectedSession> sessions, bool includeSupport = false)
    {
        var result = new Dictionary<int, Dictionary<int, List<ConnectedSession>>>();
        foreach (var s in sessions)
        {
            var m = LocalPattern().Match(s.Local);
            if (!m.Success) continue;
            var t = int.Parse(m.Groups[1].Value);
            var u = int.Parse(m.Groups[2].Value);
            if (u == TenantRules.SupportUserId && !includeSupport) continue;
            if (!result.TryGetValue(t, out var users)) result[t] = users = [];
            if (!users.TryGetValue(u, out var list)) users[u] = list = [];
            list.Add(s);
        }
        return result;
    }

    private static async Task<IResult> ListTenants(
        string? ids, ChatDbContext db, EjabberdClient ejabberd, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var filter = ParseIds(ids);
        var tenants = await db.Tenants.AsNoTracking()
            .Where(t => filter == null || filter.Contains(t.Id))
            .OrderBy(t => t.Name).ToListAsync(ct);
        var counts = await db.Users.AsNoTracking()
            .Where(u => (filter == null || filter.Contains(u.TenantId)) && u.UserId != TenantRules.SupportUserId)
            .GroupBy(u => u.TenantId)
            .Select(x => new { TenantId = x.Key, Users = x.Count(), Blocked = x.Count(u => u.BlockedAt != null) })
            .ToDictionaryAsync(x => x.TenantId, ct);
        var support = await db.ContactRules.AsNoTracking()
            .Where(r => (filter == null || filter.Contains(r.TenantId)) && r.ContactUserId == TenantRules.SupportUserId && r.Source == TenantRules.SupportSource)
            .GroupBy(r => r.TenantId)
            .Select(x => new { TenantId = x.Key, Count = x.Count() })
            .ToDictionaryAsync(x => x.TenantId, x => x.Count, ct);
        var online = ByTenant(await ejabberd.ConnectedSessionsAsync(ct));

        return Results.Ok(tenants.Select(t => ToDto(t, chat.Value,
            counts.GetValueOrDefault(t.Id)?.Users ?? 0,
            online.GetValueOrDefault(t.Id)?.Count ?? 0,
            counts.GetValueOrDefault(t.Id)?.Blocked ?? 0,
            support.GetValueOrDefault(t.Id))));
    }

    private static async Task<IResult> GetSettings(
        int tenantId, ChatDbContext db, EjabberdClient ejabberd, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var t = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        // Henüz kimse girmediyse tenant kaydı yoktur: varsayılanları döneriz (UpdatedAt = null).
        t ??= NewTenant(tenantId, chat.Value, null);
        return Results.Ok(await DtoWithCountsAsync(t, db, ejabberd, chat.Value, ct));
    }

    private static async Task<IResult> PutSettings(
        int tenantId, TenantSettingsUpdate req, ChatDbContext db, EjabberdClient ejabberd,
        IOptions<ChatOptions> chat, ILoggerFactory logs, CancellationToken ct)
    {
        var o = chat.Value;
        if (TenantRules.Validate(req, o) is { } error) return Results.BadRequest(new { error });

        var now = DateTime.UtcNow;
        var t = await db.Tenants.FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        if (t is null)
        {
            t = NewTenant(tenantId, o, now);
            db.Tenants.Add(t);
        }
        var closing = t.IsActive && !req.IsActive;
        var supportOff = t.SupportEnabled && req.SupportEnabled == false;

        if (!string.IsNullOrWhiteSpace(req.Name)) t.Name = req.Name.Trim();
        t.IsActive = req.IsActive;
        t.RetentionDays = req.RetentionDays;
        t.GroupsEnabled = req.GroupsEnabled;
        t.MaxGroupMembers = req.MaxGroupMembers;
        t.AttachmentsEnabled = req.AttachmentsEnabled;
        t.MaxAttachmentMb = req.MaxAttachmentMb;
        if (req.SupportEnabled is { } se) t.SupportEnabled = se;
        if (req.SupportName is not null) t.SupportName = string.IsNullOrWhiteSpace(req.SupportName) ? null : req.SupportName.Trim();
        t.UpdatedAt = now;
        await SupportAdminEndpoints.ApplyTenantAsync(t, db, o, ct);
        await db.SaveChangesAsync(ct);

        if (supportOff)
        {
            // Destek hattı kapatıldı: hesap pasifleşir (kişi listelerinden düşer), açık Studio bağlantıları kesilir.
            try { await ejabberd.KickUserAsync(Jid.Local(tenantId, TenantRules.SupportUserId), o.XmppDomain, ct); }
            catch (EjabberdException ex) { logs.CreateLogger("TenantAdmin").LogWarning("support kick failed for t{Tenant}: {Message}", tenantId, ex.Message); }
        }

        if (closing)
        {
            // Sohbet kapatıldı: açık bağlantılar hemen düşer; yeni oturumu Chat API vermez (chat_not_enabled).
            var log = logs.CreateLogger("TenantAdmin");
            var users = ByTenant(await ejabberd.ConnectedSessionsAsync(ct)).GetValueOrDefault(tenantId);
            foreach (var userId in users?.Keys ?? Enumerable.Empty<int>())
            {
                try { await ejabberd.KickUserAsync(Jid.Local(tenantId, userId), o.XmppDomain, ct); }
                catch (EjabberdException ex) { log.LogWarning("kick failed for t{Tenant}u{User}: {Message}", tenantId, userId, ex.Message); }
            }
        }

        return Results.Ok(await DtoWithCountsAsync(t, db, ejabberd, o, ct));
    }

    private static async Task<IResult> Sessions(
        int tenantId, ChatDbContext db, EjabberdClient ejabberd, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var online = ByTenant(await ejabberd.ConnectedSessionsAsync(ct)).GetValueOrDefault(tenantId) ?? [];
        if (online.Count == 0) return Results.Ok(Array.Empty<OnlineUserDto>());

        var ids = online.Keys.ToList();
        var users = await db.Users.AsNoTracking()
            .Where(u => u.TenantId == tenantId && ids.Contains(u.UserId))
            .ToDictionaryAsync(u => u.UserId, ct);
        var platforms = await db.Devices.AsNoTracking()
            .Where(d => d.TenantId == tenantId && ids.Contains(d.UserId))
            .Select(d => new { d.UserId, d.Platform }).Distinct().ToListAsync(ct);

        var now = DateTime.UtcNow;
        var domain = chat.Value.XmppDomain;
        var rows = online.Select(kv =>
        {
            users.TryGetValue(kv.Key, out var u);
            var local = Jid.Local(tenantId, kv.Key);
            return new OnlineUserDto(
                kv.Key, u?.RepresentativeId, $"{local}@{domain}", u?.DisplayName ?? $"User {kv.Key}", RoleName(u?.Role), u?.PhotoPath,
                platforms.Where(p => p.UserId == kv.Key).Select(p => p.Platform).Order().ToList(),
                kv.Value.OrderBy(s => s.Uptime).Select(s => new SessionDto(
                    s.Resource, s.Connection, StripV4Mapped(s.Ip), s.Status,
                    string.IsNullOrWhiteSpace(s.Statustext) ? null : s.Statustext,
                    now.AddSeconds(-s.Uptime))).ToList());
        }).OrderBy(r => r.DisplayName, StringComparer.CurrentCultureIgnoreCase);
        return Results.Ok(rows);
    }

    private static async Task<IResult> Users(
        int tenantId, ChatDbContext db, EjabberdClient ejabberd, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var online = ByTenant(await ejabberd.ConnectedSessionsAsync(ct)).GetValueOrDefault(tenantId);
        var domain = chat.Value.XmppDomain;
        var rows = await db.Users.AsNoTracking()
            .Where(u => u.TenantId == tenantId && u.UserId != TenantRules.SupportUserId)
            .OrderBy(u => u.DisplayName)
            .ToListAsync(ct);
        return Results.Ok(rows.Select(u => new AdminUserDto(
            u.UserId, u.RepresentativeId, u.JidLocal, $"{u.JidLocal}@{domain}", u.DisplayName, RoleName(u.Role), u.PhotoPath,
            u.IsActive, u.XmppRegistered, online?.ContainsKey(u.UserId) == true, u.BlockedAt, u.BlockedReason, u.CreatedAt)));
    }

    private static async Task<IResult> Kick(
        int tenantId, int userId, EjabberdClient ejabberd, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        if (userId == TenantRules.SupportUserId) return SupportAccount;
        var kicked = await ejabberd.KickUserAsync(Jid.Local(tenantId, userId), chat.Value.XmppDomain, ct);
        return Results.Ok(new { kicked });
    }

    private static async Task<IResult> Block(
        int tenantId, int userId, BlockRequest? req, ChatDbContext db, EjabberdClient ejabberd,
        IOptions<ChatOptions> chat, CancellationToken ct)
    {
        if (userId == TenantRules.SupportUserId) return SupportAccount;
        var u = await db.Users.FirstOrDefaultAsync(x => x.TenantId == tenantId && x.UserId == userId, ct);
        if (u is null) return Results.NotFound(new { error = "user_not_found" });
        var reason = req?.Reason?.Trim();
        if (reason is { Length: > 500 }) return Results.BadRequest(new { error = "invalid_reason" });

        if (u.XmppRegistered || await ejabberd.AccountExistsAsync(u.JidLocal, chat.Value.XmppDomain, ct))
        {
            // ban_account oturumları düşürür ve yeni girişi (JWT dahil) reddeder; ejabberd'de mod_private açık olmalı.
            try { await ejabberd.BanAsync(u.JidLocal, chat.Value.XmppDomain, string.IsNullOrEmpty(reason) ? "blocked" : reason, ct); }
            catch (EjabberdException ex)
            {
                return Results.Json(new { error = "ban_failed", detail = ex.Message }, statusCode: StatusCodes.Status502BadGateway);
            }
        }
        var now = DateTime.UtcNow;
        u.BlockedAt ??= now;
        u.BlockedReason = string.IsNullOrEmpty(reason) ? null : reason;
        u.UpdatedAt = now;
        await db.SaveChangesAsync(ct);
        return Results.Ok(new { u.UserId, u.BlockedAt, u.BlockedReason });
    }

    private static async Task<IResult> Unblock(
        int tenantId, int userId, ChatDbContext db, EjabberdClient ejabberd, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        if (userId == TenantRules.SupportUserId) return SupportAccount;
        var u = await db.Users.FirstOrDefaultAsync(x => x.TenantId == tenantId && x.UserId == userId, ct);
        if (u is null) return Results.NotFound(new { error = "user_not_found" });

        if (u.XmppRegistered || await ejabberd.AccountExistsAsync(u.JidLocal, chat.Value.XmppDomain, ct))
            await ejabberd.UnbanAsync(u.JidLocal, chat.Value.XmppDomain, ct);
        u.BlockedAt = null;
        u.BlockedReason = null;
        u.UpdatedAt = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        return Results.Ok(new { u.UserId, BlockedAt = (DateTime?)null });
    }

    private static readonly IResult SupportAccount = Results.BadRequest(new { error = "support_account" });

    internal static Tenant NewTenant(int tenantId, ChatOptions o, DateTime? now) => new()
    {
        Id = tenantId,
        Name = $"Tenant {tenantId}",
        RetentionDays = o.DefaultRetentionDays,
        IsActive = true,
        CreatedAt = now ?? default,
        UpdatedAt = now ?? default
    };

    private static async Task<TenantSettingsDto> DtoWithCountsAsync(
        Tenant t, ChatDbContext db, EjabberdClient ejabberd, ChatOptions o, CancellationToken ct)
    {
        var users = await db.Users.AsNoTracking().CountAsync(u => u.TenantId == t.Id && u.UserId != TenantRules.SupportUserId, ct);
        var blocked = await db.Users.AsNoTracking().CountAsync(u => u.TenantId == t.Id && u.UserId != TenantRules.SupportUserId && u.BlockedAt != null, ct);
        var support = await db.ContactRules.AsNoTracking().CountAsync(r =>
            r.TenantId == t.Id && r.ContactUserId == TenantRules.SupportUserId && r.Source == TenantRules.SupportSource, ct);
        var online = ByTenant(await ejabberd.ConnectedSessionsAsync(ct)).GetValueOrDefault(t.Id)?.Count ?? 0;
        return ToDto(t, o, users, online, blocked, support);
    }

    private static TenantSettingsDto ToDto(Tenant t, ChatOptions o, int users, int online, int blocked, int support) => new(
        t.Id, t.Name, t.IsActive, t.RetentionDays, t.GroupsEnabled, t.MaxGroupMembers, t.AttachmentsEnabled, t.MaxAttachmentMb,
        o.MaxGroupMembers, o.MaxGroupMembersCeiling, users, online, blocked,
        t.UpdatedAt == default ? null : t.UpdatedAt,
        t.SupportEnabled, TenantRules.SupportName(t, o), support);

    private static HashSet<int>? ParseIds(string? ids)
    {
        if (string.IsNullOrWhiteSpace(ids)) return null;
        return ids.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(s => int.TryParse(s, out var i) ? i : (int?)null)
            .Where(i => i is not null).Select(i => i!.Value).ToHashSet();
    }

    internal static string? RoleName(string? role) =>
        string.IsNullOrWhiteSpace(role) || int.TryParse(role, out _) ? null : role;

    private static string? StripV4Mapped(string? ip) =>
        ip is not null && ip.StartsWith("::ffff:", StringComparison.OrdinalIgnoreCase) ? ip[7..] : ip;
}

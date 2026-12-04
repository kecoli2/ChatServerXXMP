using ChatServer.Api.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Services;

public sealed record CdnReport(int Deleted, int Failed, int Pending, bool Configured, int Kept = 0, int DryRun = 0);

public sealed class AttachmentCleaner(ChatDbContext db, ICdnClient cdn, IOptions<RetentionOptions> options)
{
    private const string Direct = "direct";
    private const string GroupPhoto = "group-photo";

    public List<Guid> QueueGroupPhoto(ChatGroup group, int userId)
    {
        if (group.PhotoPath is null) return [];
        var now = DateTime.UtcNow;
        var item = new Attachment
        {
            Id = Guid.NewGuid(),
            TenantId = group.TenantId,
            UploaderUserId = userId,
            Path = group.PhotoPath,
            ConversationType = GroupPhoto,
            ConversationId = group.Id.ToString(),
            CreatedAt = now,
            ExpiredAt = now
        };
        db.Attachments.Add(item);
        return [item.Id];
    }

    public async Task<List<Guid>> ExpireIfBothClearedAsync(int tenantId, int userId, int peerId, CancellationToken ct)
    {
        var me = userId.ToString();
        var peer = peerId.ToString();
        var clears = await db.ConversationClears.AsNoTracking()
            .Where(c => c.TenantId == tenantId && c.ConversationType == Direct
                        && ((c.UserId == userId && c.ConversationId == peer) || (c.UserId == peerId && c.ConversationId == me)))
            .Select(c => c.ClearedAt)
            .ToListAsync(ct);
        if (clears.Count < 2) return [];

        var before = clears.Min();
        var items = await db.Attachments
            .Where(a => a.TenantId == tenantId && a.ConversationType == Direct && a.ExpiredAt == null && a.CreatedAt <= before
                        && ((a.UploaderUserId == userId && a.ConversationId == peer) || (a.UploaderUserId == peerId && a.ConversationId == me)))
            .ToListAsync(ct);
        if (items.Count == 0) return [];

        var now = DateTime.UtcNow;
        foreach (var a in items) a.ExpiredAt = now;
        await db.SaveChangesAsync(ct);
        return items.Select(a => a.Id).ToList();
    }

    public async Task<CdnReport> ProcessAsync(IReadOnlyCollection<Guid>? only, CancellationToken ct, int? tenantId = null)
    {
        var o = options.Value;
        var query = db.Attachments.Where(a => a.ExpiredAt != null && a.DeletedAt == null && a.DeleteAttempts < o.CdnMaxAttempts);
        if (only is not null) query = query.Where(a => only.Contains(a.Id));
        if (tenantId is not null) query = query.Where(a => a.TenantId == tenantId);
        var items = await query.OrderBy(a => a.ExpiredAt).Take(o.CdnBatchSize).ToListAsync(ct);

        int deleted = 0, failed = 0, kept = 0, dryRun = 0;
        var configured = true;
        foreach (var group in items.GroupBy(a => (a.TenantId, a.Path)))
        {
            var (owner, path) = group.Key;
            var now = DateTime.UtcNow;

            if (!ChatAttachmentPaths.IsOwnedByTenant(owner, path))
            {
                foreach (var a in group) Fail(a, "unsafe_path", o.CdnMaxAttempts);
                failed += group.Count();
                continue;
            }

            if (await db.Attachments.AnyAsync(a => a.Path == path && a.ExpiredAt == null && a.DeletedAt == null, ct) ||
                await db.Groups.AnyAsync(g => g.TenantId == owner && g.PhotoPath == path && g.DeletedAt == null, ct))
            {
                foreach (var a in group) Close(a, now, "kept_shared");
                kept += group.Count();
                continue;
            }

            var (result, error) = await cdn.DeleteAsync(path, ct);
            if (result == CdnDeleteResult.NotConfigured)
            {
                configured = false;
                continue;
            }
            if (result == CdnDeleteResult.DryRun)
            {
                dryRun += group.Count();
            }
            else if (result == CdnDeleteResult.Deleted)
            {
                var all = await db.Attachments.Where(a => a.Path == path && a.ExpiredAt != null && a.DeletedAt == null).ToListAsync(ct);
                foreach (var a in all) Close(a, now, error);
                deleted++;
            }
            else
            {
                foreach (var a in group) Fail(a, error, a.DeleteAttempts + 1);
                failed += group.Count();
            }
        }
        await db.SaveChangesAsync(ct);

        var pending = await db.Attachments.CountAsync(a => a.ExpiredAt != null && a.DeletedAt == null && (tenantId == null || a.TenantId == tenantId), ct);
        return new CdnReport(deleted, failed, pending, configured, kept, dryRun);
    }

    private static void Close(Attachment a, DateTime now, string? note)
    {
        a.DeletedAt = now;
        a.LastError = note;
    }

    private static void Fail(Attachment a, string? error, int attempts)
    {
        a.DeleteAttempts = attempts;
        a.LastError = error is { Length: > 500 } ? error[..500] : error;
    }
}

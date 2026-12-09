using ChatServer.Api.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Services;

public sealed class DirectorySyncService(
    ChatDbContext db, RepzoneDirectoryClient client, IMemoryCache cache,
    IOptions<RepzoneApiOptions> api, ILogger<DirectorySyncService> log)
{
    public const string RepzoneSource = "repzone";

    public async Task SyncAsync(ChatUser me, string? bearer, bool force, CancellationToken ct)
    {
        var o = api.Value;
        if (string.IsNullOrWhiteSpace(o.BaseUrl) || string.IsNullOrEmpty(bearer)) return;

        var cacheKey = $"dir:{me.TenantId}:{me.UserId}";
        if (!force && cache.TryGetValue(cacheKey, out _)) return;

        var team = await client.GetTeamAsync(bearer, ct);
        if (team is null) return;

        var members = team
            .Where(t => t.UserId != me.UserId && t.UserId > TenantRules.SupportUserId && (t.TenantId is null || t.TenantId == me.TenantId))
            .GroupBy(t => t.UserId).Select(g => g.First()).ToList();
        var ids = members.Select(m => m.UserId).ToHashSet();
        var now = DateTime.UtcNow;

        var existing = await db.Users
            .Where(u => u.TenantId == me.TenantId && ids.Contains(u.UserId))
            .ToDictionaryAsync(u => u.UserId, ct);

        foreach (var m in members)
        {
            if (existing.TryGetValue(m.UserId, out var user))
            {
                var representativeId = m.RepresentativeId ?? user.RepresentativeId;
                if (user.DisplayName != m.DisplayName || user.Role != m.Role || user.PhotoPath != m.PhotoPath ||
                    user.RepresentativeId != representativeId)
                {
                    user.RepresentativeId = representativeId;
                    user.DisplayName = m.DisplayName;
                    user.Role = m.Role;
                    user.PhotoPath = m.PhotoPath;
                    user.UpdatedAt = now;
                }
            }
            else
            {
                db.Users.Add(new ChatUser
                {
                    TenantId = me.TenantId,
                    UserId = m.UserId,
                    JidLocal = Jid.Local(me.TenantId, m.UserId),
                    DisplayName = m.DisplayName,
                    Role = m.Role,
                    PhotoPath = m.PhotoPath,
                    RepresentativeId = m.RepresentativeId,
                    IsActive = true,
                    CreatedAt = now,
                    UpdatedAt = now
                });
            }
        }
        await db.SaveChangesAsync(ct);

        var rules = await db.ContactRules
            .Where(r => r.TenantId == me.TenantId && (r.UserId == me.UserId || r.ContactUserId == me.UserId))
            .ToListAsync(ct);

        var ownSource = $"{RepzoneSource}:{me.UserId}";
        db.ContactRules.RemoveRange(rules.Where(r => r.Source == ownSource &&
            ((r.UserId == me.UserId && !ids.Contains(r.ContactUserId)) ||
             (r.ContactUserId == me.UserId && !ids.Contains(r.UserId)))));

        var haveOut = rules.Where(r => r.UserId == me.UserId).Select(r => r.ContactUserId).ToHashSet();
        var haveIn = rules.Where(r => r.ContactUserId == me.UserId).Select(r => r.UserId).ToHashSet();
        foreach (var id in ids)
        {
            if (!haveOut.Contains(id))
                db.ContactRules.Add(new ContactRule { TenantId = me.TenantId, UserId = me.UserId, ContactUserId = id, Source = ownSource });
            if (!haveIn.Contains(id))
                db.ContactRules.Add(new ContactRule { TenantId = me.TenantId, UserId = id, ContactUserId = me.UserId, Source = ownSource });
        }
        await db.SaveChangesAsync(ct);

        cache.Set(cacheKey, true, TimeSpan.FromMinutes(Math.Max(1, o.CacheMinutes)));
        log.LogInformation("directory synced for t{Tenant}u{User}: {Count} contacts, {Representatives} with representative id",
            me.TenantId, me.UserId, ids.Count, members.Count(m => m.RepresentativeId is not null));
    }
}

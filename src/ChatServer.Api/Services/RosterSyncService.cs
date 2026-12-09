using System.Text.Json;
using System.Text.RegularExpressions;
using ChatServer.Api.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Services;

public sealed class RosterSyncService(
    ChatDbContext db, EjabberdClient ejabberd, IMemoryCache cache,
    IOptions<ChatOptions> chat, ILogger<RosterSyncService> log)
{
    private sealed record Desired(string Name, bool SeesPeer, bool SeenByPeer)
    {
        public string Mine => Subscription(SeesPeer, SeenByPeer);
        public string Theirs => Subscription(SeenByPeer, SeesPeer);

        private static string Subscription(bool to, bool from) => to && from ? "both" : to ? "to" : "from";
    }

    public async Task SyncAsync(ChatUser me, bool force, CancellationToken ct)
    {
        try
        {
            await ApplyAsync(me, force, ct);
        }
        catch (Exception ex) when (ex is EjabberdException or JsonException)
        {
            log.LogWarning("roster sync failed for t{Tenant}u{User}: {Message}", me.TenantId, me.UserId, ex.Message);
        }
    }

    private async Task ApplyAsync(ChatUser me, bool force, CancellationToken ct)
    {
        var outgoing = await ContactQueries.ContactsOf(db, me.TenantId, me.UserId)
            .AsNoTracking()
            .Select(u => new { u.JidLocal, u.DisplayName })
            .ToListAsync(ct);

        var incoming = await (
            from r in db.ContactRules.AsNoTracking()
            where r.TenantId == me.TenantId && r.ContactUserId == me.UserId
            join u in db.Users on new { r.TenantId, r.UserId } equals new { u.TenantId, u.UserId }
            where u.IsActive && u.BlockedAt == null
            select new { u.JidLocal, u.DisplayName }).ToListAsync(ct);

        var sees = outgoing.Select(u => u.JidLocal).ToHashSet();
        var seenBy = incoming.Select(u => u.JidLocal).ToHashSet();
        var desired = outgoing.Concat(incoming)
            .DistinctBy(u => u.JidLocal)
            .ToDictionary(u => u.JidLocal, u => new Desired(u.DisplayName, sees.Contains(u.JidLocal), seenBy.Contains(u.JidLocal)));

        var cacheKey = $"roster:{me.TenantId}:{me.UserId}";
        var signature = me.DisplayName + "|" + string.Join(";",
            desired.OrderBy(d => d.Key, StringComparer.Ordinal).Select(d => $"{d.Key}:{d.Value.Mine}:{d.Value.Name}"));
        if (!force && cache.TryGetValue(cacheKey, out string? known) && known == signature) return;

        var domain = chat.Value.XmppDomain;
        var managed = new Regex($"^t{me.TenantId}u\\d+$");
        var actual = (await ejabberd.GetRosterAsync(me.JidLocal, domain, ct))
            .Select(i => (Item: i, Parts: i.Jid.Split('@', 2)))
            .Where(x => x.Parts.Length == 2 && x.Parts[1] == domain && managed.IsMatch(x.Parts[0]))
            .ToDictionary(x => x.Parts[0], x => x.Item);

        var changed = 0;
        foreach (var (peer, want) in desired)
        {
            if (actual.TryGetValue(peer, out var have) && have.Subscription == want.Mine && have.Nick == want.Name) continue;
            await ejabberd.AddRosterItemAsync(peer, me.JidLocal, domain, me.DisplayName, want.Theirs, ct);
            await ejabberd.AddRosterItemAsync(me.JidLocal, peer, domain, want.Name, want.Mine, ct);
            changed++;
        }

        foreach (var peer in actual.Keys.Where(k => !desired.ContainsKey(k)))
        {
            await ejabberd.DeleteRosterItemAsync(peer, me.JidLocal, domain, ct);
            await ejabberd.DeleteRosterItemAsync(me.JidLocal, peer, domain, ct);
            changed++;
        }

        cache.Set(cacheKey, signature, TimeSpan.FromMinutes(30));
        if (changed > 0) log.LogInformation("roster synced for t{Tenant}u{User}: {Count} changes", me.TenantId, me.UserId, changed);
    }
}

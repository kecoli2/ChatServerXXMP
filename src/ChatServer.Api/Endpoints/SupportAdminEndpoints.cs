using ChatServer.Api.Data;
using ChatServer.Api.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Endpoints;

/// <summary>
/// Studio destek hattı. Her tenant'ta UserId 0 olan tek bir ortak destek hesabı vardır (t{tenant}u0).
/// Studio operatörleri tarayıcıdan bu hesapla XMPP'ye bağlanır. Bir kullanıcı destek hesabını ancak Studio
/// onunla konuşma açınca (iki yönlü "support" kişi kuralı) kişi listesinde görür ve ona yazabilir.
/// /admin grubunun altında çalışır (X-Admin-Key); tenant ve izin denetimi Studio API'dedir.
/// </summary>
public static class SupportAdminEndpoints
{
    private static readonly IResult Disabled =
        Results.Json(new { error = "support_disabled" }, statusCode: StatusCodes.Status403Forbidden);

    public static void Map(RouteGroupBuilder g)
    {
        g.MapPost("/tenants/{tenantId:int}/support/session", Session);
        g.MapGet("/tenants/{tenantId:int}/support/conversations", Conversations);
        g.MapPost("/tenants/{tenantId:int}/support/conversations/{userId:int}", Open);
        g.MapDelete("/tenants/{tenantId:int}/support/conversations/{userId:int}", Close);
    }

    /// <summary>Destek hesabını tenant ayarıyla eşitler (ad, açık/kapalı). Kaydetmeyi çağıran yapar.</summary>
    internal static async Task ApplyTenantAsync(Tenant t, ChatDbContext db, ChatOptions o, CancellationToken ct)
    {
        var u = await db.Users.FirstOrDefaultAsync(x => x.TenantId == t.Id && x.UserId == TenantRules.SupportUserId, ct);
        if (u is null) return;
        var name = TenantRules.SupportName(t, o);
        if (u.DisplayName == name && u.IsActive == t.SupportEnabled) return;
        u.DisplayName = name;
        u.IsActive = t.SupportEnabled;
        u.UpdatedAt = DateTime.UtcNow;
    }

    private static async Task<Tenant?> EnabledTenantAsync(int tenantId, ChatDbContext db, CancellationToken ct)
    {
        var t = await db.Tenants.FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        return t is { IsActive: true, SupportEnabled: true } ? t : null;
    }

    private static async Task<ChatUser> EnsureAccountAsync(
        Tenant t, ChatDbContext db, EjabberdClient ejabberd, ChatOptions o, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        var me = await db.Users.FirstOrDefaultAsync(u => u.TenantId == t.Id && u.UserId == TenantRules.SupportUserId, ct);
        if (me is null)
        {
            me = new ChatUser
            {
                TenantId = t.Id,
                UserId = TenantRules.SupportUserId,
                JidLocal = Jid.Local(t.Id, TenantRules.SupportUserId),
                DisplayName = TenantRules.SupportName(t, o),
                IsActive = true,
                CreatedAt = now,
                UpdatedAt = now
            };
            db.Users.Add(me);
            await db.SaveChangesAsync(ct);
        }
        if (!me.XmppRegistered)
        {
            await ejabberd.EnsureAccountAsync(me.JidLocal, o.XmppDomain, ct);
            me.XmppRegistered = true;
            me.UpdatedAt = now;
            await db.SaveChangesAsync(ct);
        }
        return me;
    }

    private static async Task<IResult> Session(
        int tenantId, ChatDbContext db, EjabberdClient ejabberd, XmppTokenService tokens, RosterSyncService roster,
        IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var o = chat.Value;
        var t = await EnabledTenantAsync(tenantId, db, ct);
        if (t is null) return Disabled;

        var me = await EnsureAccountAsync(t, db, ejabberd, o, ct);
        await roster.SyncAsync(me, force: true, ct);

        var jid = $"{me.JidLocal}@{o.XmppDomain}";
        var (token, expiresAt) = tokens.Issue(jid);
        return Results.Ok(new SupportSessionResponse(jid, token, expiresAt, o.WebSocketUrl, o.XmppDomain, me.DisplayName));
    }

    private static async Task<IResult> Conversations(
        int tenantId, ChatDbContext db, EjabberdClient ejabberd, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var domain = chat.Value.XmppDomain;
        var rows = await (
            from r in db.ContactRules.AsNoTracking()
            where r.TenantId == tenantId && r.ContactUserId == TenantRules.SupportUserId && r.Source == TenantRules.SupportSource
            join u in db.Users.AsNoTracking() on new { r.TenantId, r.UserId } equals new { u.TenantId, u.UserId }
            select u).ToListAsync(ct);
        if (rows.Count == 0) return Results.Ok(Array.Empty<SupportConversationDto>());

        var online = TenantAdminEndpoints.ByTenant(await ejabberd.ConnectedSessionsAsync(ct)).GetValueOrDefault(tenantId);
        return Results.Ok(rows
            .OrderBy(u => u.DisplayName, StringComparer.CurrentCultureIgnoreCase)
            .Select(u => ToDto(u, domain, online?.ContainsKey(u.UserId) == true)));
    }

    private static async Task<IResult> Open(
        int tenantId, int userId, ChatDbContext db, EjabberdClient ejabberd, RosterSyncService roster,
        IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var o = chat.Value;
        if (userId == TenantRules.SupportUserId) return Results.BadRequest(new { error = "support_account" });
        var t = await EnabledTenantAsync(tenantId, db, ct);
        if (t is null) return Disabled;

        var user = await db.Users.FirstOrDefaultAsync(u => u.TenantId == tenantId && u.UserId == userId, ct);
        if (user is null) return Results.NotFound(new { error = "user_not_found" });
        if (!user.IsActive || user.BlockedAt is not null)
            return Results.Json(new { error = "user_not_available" }, statusCode: StatusCodes.Status409Conflict);

        await EnsureAccountAsync(t, db, ejabberd, o, ct);

        var have = await db.ContactRules
            .Where(r => r.TenantId == tenantId &&
                ((r.UserId == userId && r.ContactUserId == TenantRules.SupportUserId) ||
                 (r.UserId == TenantRules.SupportUserId && r.ContactUserId == userId)))
            .Select(r => r.UserId).ToListAsync(ct);
        if (!have.Contains(userId))
            db.ContactRules.Add(new ContactRule { TenantId = tenantId, UserId = userId, ContactUserId = TenantRules.SupportUserId, Source = TenantRules.SupportSource });
        if (!have.Contains(TenantRules.SupportUserId))
            db.ContactRules.Add(new ContactRule { TenantId = tenantId, UserId = TenantRules.SupportUserId, ContactUserId = userId, Source = TenantRules.SupportSource });
        await db.SaveChangesAsync(ct);

        // Kullanıcının roster'ı iki tarafı birden yazar (kullanıcı ↔ destek).
        await roster.SyncAsync(user, force: true, ct);

        var online = TenantAdminEndpoints.ByTenant(await ejabberd.ConnectedSessionsAsync(ct)).GetValueOrDefault(tenantId);
        return Results.Ok(ToDto(user, o.XmppDomain, online?.ContainsKey(userId) == true));
    }

    private static async Task<IResult> Close(
        int tenantId, int userId, ChatDbContext db, RosterSyncService roster, CancellationToken ct)
    {
        if (userId == TenantRules.SupportUserId) return Results.BadRequest(new { error = "support_account" });
        var rules = await db.ContactRules
            .Where(r => r.TenantId == tenantId && r.Source == TenantRules.SupportSource &&
                ((r.UserId == userId && r.ContactUserId == TenantRules.SupportUserId) ||
                 (r.UserId == TenantRules.SupportUserId && r.ContactUserId == userId)))
            .ToListAsync(ct);
        if (rules.Count == 0) return Results.Ok(new { closed = false });

        db.ContactRules.RemoveRange(rules);
        await db.SaveChangesAsync(ct);

        var user = await db.Users.FirstOrDefaultAsync(u => u.TenantId == tenantId && u.UserId == userId, ct);
        if (user is not null) await roster.SyncAsync(user, force: true, ct);
        return Results.Ok(new { closed = true });
    }

    private static SupportConversationDto ToDto(ChatUser u, string domain, bool online) => new(
        u.UserId, u.RepresentativeId, $"{u.JidLocal}@{domain}", u.DisplayName, TenantAdminEndpoints.RoleName(u.Role), u.PhotoPath,
        online, u.IsActive, u.BlockedAt);
}

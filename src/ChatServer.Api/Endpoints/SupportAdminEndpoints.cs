using ChatServer.Api.Data;
using ChatServer.Api.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Endpoints;

/// <summary>
/// Studio destek hattı. Her tenant'ta UserId 0 olan tek bir ortak destek hesabı vardır (t{tenant}u0).
/// Studio operatörleri tarayıcıdan bu hesapla XMPP'ye bağlanır. Bir kullanıcı destek hesabını ancak Studio
/// onunla konuşma açınca (iki yönlü "support" kişi kuralı) kişi listesinde görür ve ona yazabilir.
/// Her açılış bir destek kaydıdır (SupportTicket): kim açtı, kim üstlendi, kim kapattı, anket cevabı.
/// /admin grubunun altında çalışır (X-Admin-Key); tenant ve izin denetimi Studio API'dedir.
/// </summary>
public static class SupportAdminEndpoints
{
    /// <summary>Destek sinyallerinin XML ad alanı (Studio'nun operator öğesiyle aynı).</summary>
    public const string Ns = "urn:repzone:chat:support";

    private static readonly IResult Disabled =
        Results.Json(new { error = "support_disabled" }, statusCode: StatusCodes.Status403Forbidden);

    public static void Map(RouteGroupBuilder g)
    {
        g.MapPost("/tenants/{tenantId:int}/support/session", Session);
        g.MapGet("/tenants/{tenantId:int}/support/conversations", Conversations);
        g.MapPost("/tenants/{tenantId:int}/support/conversations/{userId:int}", Open);
        g.MapPost("/tenants/{tenantId:int}/support/conversations/{userId:int}/assign", Assign);
        g.MapPost("/tenants/{tenantId:int}/support/conversations/{userId:int}/close", CloseWithStats);
        g.MapDelete("/tenants/{tenantId:int}/support/conversations/{userId:int}", Close);
        g.MapGet("/support/inbox", Inbox);
        g.MapGet("/support/tickets", Tickets);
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

    /// <summary>Açık konuşmalar (destek kuralı olan kullanıcılar) ve açık kayıtları; tenant listesi boşsa hepsi.</summary>
    private static async Task<List<(ChatUser User, SupportTicket? Ticket)>> OpenConversationsAsync(
        ICollection<int>? tenantIds, ChatDbContext db, CancellationToken ct)
    {
        var rules = db.ContactRules.AsNoTracking()
            .Where(r => r.ContactUserId == TenantRules.SupportUserId && r.Source == TenantRules.SupportSource);
        if (tenantIds is { Count: > 0 }) rules = rules.Where(r => tenantIds.Contains(r.TenantId));
        var users = await (
            from r in rules
            join u in db.Users.AsNoTracking() on new { r.TenantId, r.UserId } equals new { u.TenantId, u.UserId }
            select u).ToListAsync(ct);
        if (users.Count == 0) return [];

        var tenants = users.Select(u => u.TenantId).Distinct().ToList();
        var tickets = await db.SupportTickets.AsNoTracking()
            .Where(x => tenants.Contains(x.TenantId) && x.ClosedAt == null)
            .ToListAsync(ct);
        var byUser = tickets
            .GroupBy(x => (x.TenantId, x.UserId))
            .ToDictionary(gr => gr.Key, gr => gr.OrderByDescending(x => x.OpenedAt).First());
        return users.Select(u => (u, byUser.GetValueOrDefault((u.TenantId, u.UserId)))).ToList();
    }

    private static async Task<IResult> Conversations(
        int tenantId, ChatDbContext db, EjabberdClient ejabberd, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var domain = chat.Value.XmppDomain;
        var rows = await OpenConversationsAsync([tenantId], db, ct);
        if (rows.Count == 0) return Results.Ok(Array.Empty<SupportConversationDto>());

        var online = TenantAdminEndpoints.ByTenant(await ejabberd.ConnectedSessionsAsync(ct)).GetValueOrDefault(tenantId);
        return Results.Ok(rows
            .OrderBy(x => x.User.DisplayName, StringComparer.CurrentCultureIgnoreCase)
            .Select(x => ToDto(x.User, x.Ticket, domain, online?.ContainsKey(x.User.UserId) == true)));
    }

    /// <summary>Tek gelen kutusu: verilen tenant'ların (boşsa hepsinin) açık destek konuşmaları.</summary>
    private static async Task<IResult> Inbox(
        string? tenantIds, ChatDbContext db, EjabberdClient ejabberd, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var o = chat.Value;
        var ids = ParseIds(tenantIds);
        if (ids is null) return Results.BadRequest(new { error = "invalid_tenant_ids" });
        var rows = await OpenConversationsAsync(ids, db, ct);
        if (rows.Count == 0) return Results.Ok(Array.Empty<SupportInboxItemDto>());

        var tenantSet = rows.Select(x => x.User.TenantId).Distinct().ToList();
        var tenants = await db.Tenants.AsNoTracking()
            .Where(t => tenantSet.Contains(t.Id) && t.IsActive && t.SupportEnabled)
            .ToDictionaryAsync(t => t.Id, ct);
        var online = TenantAdminEndpoints.ByTenant(await ejabberd.ConnectedSessionsAsync(ct));
        return Results.Ok(rows
            .Where(x => tenants.ContainsKey(x.User.TenantId))
            .Select(x =>
            {
                var t = tenants[x.User.TenantId];
                var on = online.GetValueOrDefault(t.Id)?.ContainsKey(x.User.UserId) == true;
                return new SupportInboxItemDto(t.Id, t.Name, TenantRules.SupportName(t, o), ToDto(x.User, x.Ticket, o.XmppDomain, on));
            })
            .OrderBy(x => x.TenantName, StringComparer.CurrentCultureIgnoreCase)
            .ThenBy(x => x.Conversation.DisplayName, StringComparer.CurrentCultureIgnoreCase));
    }

    private static async Task<IResult> Open(
        int tenantId, int userId, SupportOperatorRequest? req, ChatDbContext db, EjabberdClient ejabberd, RosterSyncService roster,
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

        // Açık kayıt yoksa yeni destek kaydı; açan operatör üstlenmiş sayılır.
        var ticket = await OpenTicketAsync(tenantId, userId, db, ct);
        if (ticket is null)
        {
            var now = DateTime.UtcNow;
            var (opId, opName) = Operator(req);
            ticket = new SupportTicket
            {
                Id = Guid.NewGuid(), TenantId = tenantId, UserId = userId, OpenedAt = now,
                OpenedById = opId, OpenedByName = opName,
                AssigneeId = opId, AssigneeName = opName, AssignedAt = opId is null ? null : now
            };
            db.SupportTickets.Add(ticket);
        }
        await db.SaveChangesAsync(ct);

        // Kullanıcının roster'ı iki tarafı birden yazar (kullanıcı ↔ destek).
        await roster.SyncAsync(user, force: true, ct);

        var online = TenantAdminEndpoints.ByTenant(await ejabberd.ConnectedSessionsAsync(ct)).GetValueOrDefault(tenantId);
        return Results.Ok(ToDto(user, ticket, o.XmppDomain, online?.ContainsKey(userId) == true));
    }

    /// <summary>Üstlenme / devretme: operatör verilirse ona atanır, boşsa üstlenme bırakılır.</summary>
    private static async Task<IResult> Assign(
        int tenantId, int userId, SupportOperatorRequest? req, ChatDbContext db, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        if (!await HasRulesAsync(tenantId, userId, db, ct)) return Results.NotFound(new { error = "conversation_not_open" });
        var ticket = await OpenTicketAsync(tenantId, userId, db, ct) ?? NewTicket(tenantId, userId, null, db);
        var (opId, opName) = Operator(req);
        ticket.AssigneeId = opId;
        ticket.AssigneeName = opName;
        ticket.AssignedAt = opId is null ? null : DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        var user = await db.Users.AsNoTracking().FirstAsync(u => u.TenantId == tenantId && u.UserId == userId, ct);
        return Results.Ok(ToDto(user, ticket, chat.Value.XmppDomain, false));
    }

    /// <summary>Eski istemciler için (özetsiz, anket isteği yok).</summary>
    private static Task<IResult> Close(
        int tenantId, int userId, ChatDbContext db, RosterSyncService roster, EjabberdClient ejabberd,
        IOptions<ChatOptions> chat, ILoggerFactory logs, CancellationToken ct) =>
        CloseAsync(tenantId, userId, new SupportCloseRequest(null, null, AskRating: false), db, roster, ejabberd, chat.Value, logs, ct);

    private static Task<IResult> CloseWithStats(
        int tenantId, int userId, SupportCloseRequest? req, ChatDbContext db, RosterSyncService roster, EjabberdClient ejabberd,
        IOptions<ChatOptions> chat, ILoggerFactory logs, CancellationToken ct) =>
        CloseAsync(tenantId, userId, req ?? new SupportCloseRequest(null, null), db, roster, ejabberd, chat.Value, logs, ct);

    /// <summary>
    /// Kapatma: kayıt kapanır, destek kuralları kalkar, konuşma kullanıcı tarafında silinir (destek hesabının arşivi
    /// saklama süresi boyunca durur), kullanıcıya "konuşma kapandı" sinyali (anket isteğiyle) gider.
    /// </summary>
    private static async Task<IResult> CloseAsync(
        int tenantId, int userId, SupportCloseRequest req, ChatDbContext db, RosterSyncService roster, EjabberdClient ejabberd,
        ChatOptions o, ILoggerFactory logs, CancellationToken ct)
    {
        if (userId == TenantRules.SupportUserId) return Results.BadRequest(new { error = "support_account" });
        var rules = await db.ContactRules
            .Where(r => r.TenantId == tenantId && r.Source == TenantRules.SupportSource &&
                ((r.UserId == userId && r.ContactUserId == TenantRules.SupportUserId) ||
                 (r.UserId == TenantRules.SupportUserId && r.ContactUserId == userId)))
            .ToListAsync(ct);
        var ticket = await OpenTicketAsync(tenantId, userId, db, ct);
        if (rules.Count == 0 && ticket is null) return Results.Ok(new { closed = false });

        var now = DateTime.UtcNow;
        var (opId, opName) = (req.OperatorId, Trim(req.OperatorName, 100));
        ticket ??= NewTicket(tenantId, userId, null, db);
        ticket.ClosedAt = now;
        ticket.ClosedById = opId;
        ticket.ClosedByName = opName;
        ticket.InCount = Math.Max(0, req.InCount);
        ticket.OutCount = Math.Max(0, req.OutCount);
        ticket.FirstResponseAt = req.FirstResponseAt is { } fr && fr >= ticket.OpenedAt.AddMinutes(-1) ? fr.ToUniversalTime() : null;
        ticket.Operators = Trim(string.Join(", ", (req.Operators ?? []).Select(x => x.Trim()).Where(x => x.Length > 0).Distinct()), 400);
        ticket.RatingRequested = req.AskRating;
        db.ContactRules.RemoveRange(rules);
        await db.SaveChangesAsync(ct);

        var user = await db.Users.FirstOrDefaultAsync(u => u.TenantId == tenantId && u.UserId == userId, ct);
        if (user is null) return Results.Ok(new { closed = true, ticketId = ticket.Id });
        await roster.SyncAsync(user, force: true, ct);

        var log = logs.CreateLogger(nameof(SupportAdminEndpoints));
        var supportJid = $"{Jid.Local(tenantId, TenantRules.SupportUserId)}@{o.XmppDomain}";
        var userJid = $"{user.JidLocal}@{o.XmppDomain}";
        try
        {
            // Kullanıcı tarafında sil: kendi arşivindeki kopya + silme tarihi (diğer cihazları ve yeniden kurulumu temizler).
            await ejabberd.RemoveArchiveWithPeerAsync(user.JidLocal, o.XmppDomain, supportJid, ct);
            var clear = await db.ConversationClears.FirstOrDefaultAsync(x =>
                x.TenantId == tenantId && x.UserId == userId && x.ConversationType == "direct" && x.ConversationId == "0", ct);
            if (clear is null)
            {
                clear = new ConversationClear { TenantId = tenantId, UserId = userId, ConversationType = "direct", ConversationId = "0" };
                db.ConversationClears.Add(clear);
            }
            clear.ClearedAt = now;
            await db.SaveChangesAsync(ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            log.LogError(ex, "support close: clearing user side failed (tenant {Tenant}, user {User})", tenantId, userId);
        }

        try
        {
            // Sinyal gövdesizdir (push üretmez); store ipucuyla çevrimdışı kullanıcıya bağlanınca ulaşır.
            var stanza =
                $"<message type='chat' from='{supportJid}' to='{userJid}' id='{Guid.NewGuid()}'>" +
                $"<support-closed xmlns='{Ns}' ticket='{ticket.Id}' rating='{(req.AskRating ? "true" : "false")}' at='{now:O}'/>" +
                "<store xmlns='urn:xmpp:hints'/></message>";
            await ejabberd.SendStanzaAsync(supportJid, userJid, stanza, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            log.LogError(ex, "support close: signal failed (tenant {Tenant}, user {User})", tenantId, userId);
        }
        return Results.Ok(new { closed = true, ticketId = ticket.Id });
    }

    /// <summary>Rapor: kayıtlar (yeniden eskiye). Tenant listesi boşsa hepsi; tarih açılışa göredir.</summary>
    private static async Task<IResult> Tickets(
        string? tenantIds, DateTime? from, DateTime? to, int? take, ChatDbContext db, CancellationToken ct)
    {
        var ids = ParseIds(tenantIds);
        if (ids is null) return Results.BadRequest(new { error = "invalid_tenant_ids" });
        var q = db.SupportTickets.AsNoTracking().AsQueryable();
        if (ids.Count > 0) q = q.Where(x => ids.Contains(x.TenantId));
        if (from is { } f) q = q.Where(x => x.OpenedAt >= f.ToUniversalTime());
        if (to is { } t) q = q.Where(x => x.OpenedAt < t.ToUniversalTime());
        var limit = Math.Clamp(take ?? 2000, 1, 5000);

        var rows = await (
            from x in q
            join u in db.Users.AsNoTracking() on new { x.TenantId, x.UserId } equals new { u.TenantId, u.UserId } into us
            from u in us.DefaultIfEmpty()
            join tn in db.Tenants.AsNoTracking() on x.TenantId equals tn.Id into ts
            from tn in ts.DefaultIfEmpty()
            orderby x.OpenedAt descending
            select new { x, UserName = u == null ? null : u.DisplayName, TenantName = tn == null ? null : tn.Name })
            .Take(limit).ToListAsync(ct);
        return Results.Ok(rows.Select(r => TicketDto(r.x, r.TenantName, r.UserName)));
    }

    internal static SupportTicketDto TicketDto(SupportTicket x, string? tenantName, string? userName) => new(
        x.Id, x.TenantId, tenantName, x.UserId, userName, Utc(x.OpenedAt), x.OpenedById, x.OpenedByName,
        x.AssigneeId, x.AssigneeName, Utc(x.AssignedAt), Utc(x.ClosedAt), x.ClosedById, x.ClosedByName,
        Utc(x.FirstResponseAt), x.InCount, x.OutCount, x.Operators,
        x.RatingRequested, x.Rating, x.Resolved, x.RatingComment, Utc(x.RatedAt), Utc(x.RatingSkippedAt));

    private static DateTime Utc(DateTime d) => DateTime.SpecifyKind(d, DateTimeKind.Utc);
    private static DateTime? Utc(DateTime? d) => d is { } v ? Utc(v) : null;

    private static Task<SupportTicket?> OpenTicketAsync(int tenantId, int userId, ChatDbContext db, CancellationToken ct) =>
        db.SupportTickets.Where(x => x.TenantId == tenantId && x.UserId == userId && x.ClosedAt == null)
            .OrderByDescending(x => x.OpenedAt).FirstOrDefaultAsync(ct);

    private static SupportTicket NewTicket(int tenantId, int userId, SupportOperatorRequest? req, ChatDbContext db)
    {
        var (opId, opName) = Operator(req);
        var t = new SupportTicket { Id = Guid.NewGuid(), TenantId = tenantId, UserId = userId, OpenedAt = DateTime.UtcNow, OpenedById = opId, OpenedByName = opName };
        db.SupportTickets.Add(t);
        return t;
    }

    private static Task<bool> HasRulesAsync(int tenantId, int userId, ChatDbContext db, CancellationToken ct) =>
        db.ContactRules.AnyAsync(r => r.TenantId == tenantId && r.UserId == userId &&
            r.ContactUserId == TenantRules.SupportUserId && r.Source == TenantRules.SupportSource, ct);

    private static (int? Id, string? Name) Operator(SupportOperatorRequest? req) =>
        req?.OperatorId is > 0 ? (req.OperatorId, Trim(req.OperatorName, 100)) : (null, null);

    private static string? Trim(string? s, int max)
    {
        s = s?.Trim();
        return string.IsNullOrEmpty(s) ? null : s.Length <= max ? s : s[..max];
    }

    /// <summary>"1,2,3" → liste; boş → boş liste (hepsi); bozuk → null.</summary>
    private static List<int>? ParseIds(string? csv)
    {
        if (string.IsNullOrWhiteSpace(csv)) return [];
        var list = new List<int>();
        foreach (var p in csv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (!int.TryParse(p, out var id) || id <= 0) return null;
            list.Add(id);
        }
        return list.Count > 500 ? null : list;
    }

    private static SupportConversationDto ToDto(ChatUser u, SupportTicket? t, string domain, bool online) => new(
        u.UserId, u.RepresentativeId, $"{u.JidLocal}@{domain}", u.DisplayName, TenantAdminEndpoints.RoleName(u.Role), u.PhotoPath,
        online, u.IsActive, u.BlockedAt, u.TenantId, t?.Id, t is null ? null : Utc(t.OpenedAt), t?.AssigneeId, t?.AssigneeName);
}

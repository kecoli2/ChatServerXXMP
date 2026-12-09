using ChatServer.Api.Data;
using ChatServer.Api.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Endpoints;

public static class ChatEndpoints
{
    public static void Map(WebApplication app)
    {
        var g = app.MapGroup("/chat").RequireAuthorization().RequireRateLimiting("chat");
        g.MapPost("/session", Session).RequireRateLimiting("session");
        g.MapGet("/contacts", Contacts);
        g.MapPost("/attachments", RegisterAttachment);
        g.MapGet("/settings", Settings);
    }

    private static async Task<IResult> Settings(
        HttpContext http, CallerResolver caller, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        return Results.Ok(TenantRules.ToSettings(c.Tenant!, chat.Value));
    }

    private static async Task<IResult> Session(
        HttpContext http, CallerResolver caller, EjabberdClient ejabberd, XmppTokenService tokens,
        RosterSyncService roster, ChatDbContext db, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;
        var o = chat.Value;

        if (!me.XmppRegistered)
        {
            await ejabberd.EnsureAccountAsync(me.JidLocal, o.XmppDomain, ct);
            me.XmppRegistered = true;
            me.UpdatedAt = DateTime.UtcNow;
            await db.SaveChangesAsync(ct);
        }

        await roster.SyncAsync(me, force: true, ct);

        var jid = $"{me.JidLocal}@{o.XmppDomain}";
        var (token, expiresAt) = tokens.Issue(jid);
        return Results.Ok(new SessionResponse(jid, token, expiresAt, o.WebSocketUrl, o.XmppDomain, o.MucDomain, o.XmppHost, o.XmppPort,
            TenantRules.ToSettings(c.Tenant!, o)));
    }

    private static async Task<IResult> Contacts(
        HttpContext http, CallerResolver caller, RosterSyncService roster, ChatDbContext db,
        IOptions<ChatOptions> chat, CancellationToken ct, bool refresh = false)
    {
        var c = await caller.ResolveAsync(http, ct, refresh);
        if (c.Error is not null) return c.Error;
        var me = c.User!;
        await roster.SyncAsync(me, refresh, ct);

        var rows = await ContactQueries.ContactsOf(db, me.TenantId, me.UserId)
            .AsNoTracking()
            .OrderBy(u => u.DisplayName)
            .Select(u => new { u.UserId, u.RepresentativeId, u.JidLocal, u.DisplayName, u.Role, u.PhotoPath })
            .ToListAsync(ct);

        var domain = chat.Value.XmppDomain;
        return Results.Ok(rows.Select(r => new ContactDto(r.UserId, r.RepresentativeId, $"{r.JidLocal}@{domain}", r.DisplayName, RoleName(r.Role), r.PhotoPath)));
    }

    private static string? RoleName(string? role) =>
        string.IsNullOrWhiteSpace(role) || int.TryParse(role, out _) ? null : role;

    private static async Task<IResult> RegisterAttachment(
        AttachmentRequest req, HttpContext http, CallerResolver caller, ChatDbContext db, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;

        var path = ChatAttachmentPaths.Normalize(req.Path);
        if (!ChatAttachmentPaths.IsOwnedByTenant(me.TenantId, path))
            return Results.BadRequest(new { error = "invalid_path" });
        if (req.SizeBytes is < 0)
            return Results.BadRequest(new { error = "invalid_size" });
        var tenant = c.Tenant!;
        if (!tenant.AttachmentsEnabled)
            return Results.Json(new { error = "attachments_disabled" }, statusCode: StatusCodes.Status403Forbidden);
        if (tenant.MaxAttachmentMb is { } maxMb && req.SizeBytes > maxMb * 1024L * 1024L)
            return Results.BadRequest(new { error = "attachment_too_large", maxMb });

        string conversationId;
        switch (req.ConversationType)
        {
            case "direct":
                if (!int.TryParse(req.ConversationId, out var peerId))
                    return Results.BadRequest(new { error = "invalid_conversation" });
                var isContact = await ContactQueries.ContactsOf(db, me.TenantId, me.UserId).AnyAsync(u => u.UserId == peerId, ct);
                if (!isContact) return Results.Json(new { error = "contact_not_allowed" }, statusCode: StatusCodes.Status403Forbidden);
                conversationId = peerId.ToString();
                break;
            case "group":
                if (!Guid.TryParse(req.ConversationId, out var groupId))
                    return Results.BadRequest(new { error = "invalid_conversation" });
                var isMember = await db.GroupMembers.AnyAsync(m =>
                    m.GroupId == groupId && m.TenantId == me.TenantId && m.UserId == me.UserId && m.Group.DeletedAt == null, ct);
                if (!isMember) return Results.Json(new { error = "not_a_member" }, statusCode: StatusCodes.Status403Forbidden);
                conversationId = groupId.ToString();
                break;
            default:
                return Results.BadRequest(new { error = "invalid_conversation_type" });
        }

        var attachment = new Attachment
        {
            Id = Guid.NewGuid(),
            TenantId = me.TenantId,
            UploaderUserId = me.UserId,
            Path = path,
            ConversationType = req.ConversationType,
            ConversationId = conversationId,
            SizeBytes = req.SizeBytes,
            CreatedAt = DateTime.UtcNow
        };
        db.Attachments.Add(attachment);
        await db.SaveChangesAsync(ct);
        return Results.Created($"/chat/attachments/{attachment.Id}", new AttachmentResponse(attachment.Id));
    }
}

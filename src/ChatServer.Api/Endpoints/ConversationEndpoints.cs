using System.Linq.Expressions;
using ChatServer.Api.Data;
using ChatServer.Api.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Endpoints;

public static class ConversationEndpoints
{
    private const string Direct = "direct";
    private const string Group = "group";

    public static void Map(WebApplication app)
    {
        var g = app.MapGroup("/chat/conversations").RequireAuthorization().RequireRateLimiting("chat");
        g.MapGet("/cleared", List);
        g.MapDelete("/direct/{userId:int}", ClearDirect);
        g.MapDelete("/group/{groupId:guid}", ClearGroup);
        g.MapDelete("/room/{roomName}", ClearRoom);
    }

    private static async Task<IResult> List(
        HttpContext http, CallerResolver caller, ChatDbContext db, IOptions<ChatOptions> opt, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;
        var o = opt.Value;

        var rows = await db.ConversationClears.AsNoTracking()
            .Where(x => x.TenantId == me.TenantId && x.UserId == me.UserId)
            .ToListAsync(ct);

        var peerIds = rows.Where(r => r.ConversationType == Direct).Select(r => int.Parse(r.ConversationId)).ToList();
        var peers = await db.Users.AsNoTracking()
            .Where(u => u.TenantId == me.TenantId && peerIds.Contains(u.UserId))
            .ToDictionaryAsync(u => u.UserId.ToString(), u => $"{u.JidLocal}@{o.XmppDomain}", ct);

        var groupIds = rows.Where(r => r.ConversationType == Group).Select(r => Guid.Parse(r.ConversationId)).ToList();
        var rooms = await db.Groups.AsNoTracking()
            .Where(x => x.TenantId == me.TenantId && groupIds.Contains(x.Id))
            .ToDictionaryAsync(x => x.Id.ToString(), x => $"{x.RoomName}@{o.MucDomain}", ct);

        var result = new List<ClearedConversationDto>();
        foreach (var r in rows)
        {
            var map = r.ConversationType == Direct ? peers : rooms;
            if (map.TryGetValue(r.ConversationId, out var jid))
                result.Add(ToDto(r, jid));
        }
        return Results.Ok(result);
    }

    private static async Task<IResult> ClearDirect(
        int userId, HttpContext http, CallerResolver caller, ChatDbContext db,
        EjabberdClient ejabberd, AttachmentCleaner cleaner, ILoggerFactory logs, IOptions<ChatOptions> opt, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;
        var o = opt.Value;

        if (userId == me.UserId) return Results.NotFound();
        var peer = await db.Users.AsNoTracking()
            .FirstOrDefaultAsync(u => u.TenantId == me.TenantId && u.UserId == userId, ct);
        if (peer is null) return Results.NotFound();

        var result = await ClearAsync(me, Direct, userId.ToString(), $"{peer.JidLocal}@{o.XmppDomain}", db, ejabberd, o, ct);
        try
        {
            var released = await cleaner.ExpireIfBothClearedAsync(me.TenantId, me.UserId, userId, ct);
            if (released.Count > 0) await cleaner.ProcessAsync(released, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logs.CreateLogger(nameof(ConversationEndpoints)).LogError(ex, "attachment cleanup failed");
        }
        return result;
    }

    private static Task<IResult> ClearGroup(
        Guid groupId, HttpContext http, CallerResolver caller, ChatDbContext db,
        EjabberdClient ejabberd, IOptions<ChatOptions> opt, CancellationToken ct) =>
        ClearGroupAsync(x => x.Id == groupId, http, caller, db, ejabberd, opt.Value, ct);

    private static Task<IResult> ClearRoom(
        string roomName, HttpContext http, CallerResolver caller, ChatDbContext db,
        EjabberdClient ejabberd, IOptions<ChatOptions> opt, CancellationToken ct) =>
        ClearGroupAsync(x => x.RoomName == roomName, http, caller, db, ejabberd, opt.Value, ct);

    private static async Task<IResult> ClearGroupAsync(
        Expression<Func<ChatGroup, bool>> match, HttpContext http, CallerResolver caller, ChatDbContext db,
        EjabberdClient ejabberd, ChatOptions o, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;

        var group = await db.Groups.AsNoTracking().Where(x => x.TenantId == me.TenantId).FirstOrDefaultAsync(match, ct);
        if (group is null) return Results.NotFound();

        return await ClearAsync(me, Group, group.Id.ToString(), $"{group.RoomName}@{o.MucDomain}", db, ejabberd, o, ct);
    }

    private static async Task<IResult> ClearAsync(
        ChatUser me, string type, string id, string jid, ChatDbContext db,
        EjabberdClient ejabberd, ChatOptions o, CancellationToken ct)
    {
        var clearedAt = DateTime.UtcNow;
        await ejabberd.RemoveArchiveWithPeerAsync(me.JidLocal, o.XmppDomain, jid, ct);

        var row = await db.ConversationClears.FirstOrDefaultAsync(
            x => x.TenantId == me.TenantId && x.UserId == me.UserId && x.ConversationType == type && x.ConversationId == id, ct);
        if (row is null)
        {
            row = new ConversationClear { TenantId = me.TenantId, UserId = me.UserId, ConversationType = type, ConversationId = id };
            db.ConversationClears.Add(row);
        }
        row.ClearedAt = clearedAt;
        await db.SaveChangesAsync(ct);
        return Results.Ok(ToDto(row, jid));
    }

    private static ClearedConversationDto ToDto(ConversationClear r, string jid) =>
        new(r.ConversationType, r.ConversationId, jid, DateTime.SpecifyKind(r.ClearedAt, DateTimeKind.Utc));
}

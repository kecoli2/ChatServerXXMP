using ChatServer.Api.Data;
using ChatServer.Api.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Endpoints;

public static class GroupEndpoints
{
    public static void Map(WebApplication app)
    {
        var g = app.MapGroup("/chat/groups").RequireAuthorization().RequireRateLimiting("chat");
        g.MapGet("", List);
        g.MapPost("", Create);
        g.MapGet("/{id:guid}", Detail);
        g.MapPost("/{id:guid}/members", AddMembers);
        g.MapDelete("/{id:guid}/members/{userId:int}", RemoveMember);
        g.MapDelete("/{id:guid}", Delete);
        g.MapPut("/{id:guid}/photo", SetPhoto);
        g.MapDelete("/{id:guid}/photo", RemovePhoto);
    }

    private static IResult Forbidden(string error) =>
        Results.Json(new { error }, statusCode: StatusCodes.Status403Forbidden);

    private static async Task<IResult> List(
        HttpContext http, CallerResolver caller, ChatDbContext db, IOptions<ChatOptions> opt, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;

        var rows = await db.GroupMembers.AsNoTracking()
            .Where(m => m.TenantId == me.TenantId && m.UserId == me.UserId && m.Group.DeletedAt == null)
            .Select(m => new { m.Group.Id, m.Group.Name, m.Group.RoomName, m.Group.OwnerUserId, m.Group.PhotoPath, Count = m.Group.Members.Count })
            .ToListAsync(ct);

        var muc = opt.Value.MucDomain;
        return Results.Ok(rows.Select(r => new GroupSummary(
            r.Id, r.Name, $"{r.RoomName}@{muc}", r.OwnerUserId, r.OwnerUserId == me.UserId, r.Count, r.PhotoPath)));
    }

    private static async Task<IResult> Create(
        CreateGroupRequest req, HttpContext http, CallerResolver caller, ChatDbContext db,
        EjabberdClient ejabberd, IOptions<ChatOptions> opt, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;
        var o = opt.Value;

        if (!c.Tenant!.GroupsEnabled) return Forbidden("groups_disabled");
        var max = TenantRules.MaxGroupMembers(c.Tenant, o);

        var name = req.Name?.Trim() ?? "";
        if (name.Length == 0 || name.Length > o.MaxGroupNameLength)
            return Results.BadRequest(new { error = "invalid_name" });

        var ids = (req.MemberUserIds ?? []).Where(i => i != me.UserId).Distinct().ToList();
        if (ids.Count == 0) return Results.BadRequest(new { error = "no_members" });
        if (ids.Count + 1 > max)
            return Results.BadRequest(new { error = "too_many_members", max });

        // Destek hesabı (UserId 0) gruba eklenemez.
        var allowed = await ContactQueries.ContactsOf(db, me.TenantId, me.UserId)
            .Where(u => ids.Contains(u.UserId) && u.UserId != TenantRules.SupportUserId).ToListAsync(ct);
        if (allowed.Count != ids.Count) return Forbidden("member_not_allowed");

        var now = DateTime.UtcNow;
        var group = new ChatGroup
        {
            Id = Guid.NewGuid(),
            TenantId = me.TenantId,
            Name = name,
            OwnerUserId = me.UserId,
            CreatedAt = now
        };
        group.RoomName = $"g{group.Id:N}";
        group.Members.Add(new GroupMember { TenantId = me.TenantId, UserId = me.UserId, IsOwner = true, JoinedAt = now });
        foreach (var u in allowed)
            group.Members.Add(new GroupMember { TenantId = me.TenantId, UserId = u.UserId, JoinedAt = now });

        try
        {
            await ejabberd.CreateRoomAsync(group.RoomName, o.MucDomain, o.XmppDomain, name, ct);
            await ejabberd.SetAffiliationAsync(group.RoomName, o.MucDomain, me.JidLocal, o.XmppDomain, "member", ct);
            foreach (var u in allowed)
                await ejabberd.SetAffiliationAsync(group.RoomName, o.MucDomain, u.JidLocal, o.XmppDomain, "member", ct);
            await ejabberd.SubscribeRoomAsync(group.RoomName, o.MucDomain, me.JidLocal, o.XmppDomain, me.JidLocal, ct);
            foreach (var u in allowed)
                await ejabberd.SubscribeRoomAsync(group.RoomName, o.MucDomain, u.JidLocal, o.XmppDomain, u.JidLocal, ct);
            db.Groups.Add(group);
            await db.SaveChangesAsync(ct);
        }
        catch
        {
            try { await ejabberd.DestroyRoomAsync(group.RoomName, o.MucDomain, CancellationToken.None); } catch { }
            throw;
        }

        return Results.Created($"/chat/groups/{group.Id}",
            new GroupSummary(group.Id, group.Name, $"{group.RoomName}@{o.MucDomain}", me.UserId, true, group.Members.Count, null));
    }

    private static async Task<IResult> Detail(
        Guid id, HttpContext http, CallerResolver caller, ChatDbContext db, IOptions<ChatOptions> opt, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;

        var g = await db.Groups.AsNoTracking()
            .FirstOrDefaultAsync(x => x.Id == id && x.TenantId == me.TenantId && x.DeletedAt == null, ct);
        if (g is null) return Results.NotFound();

        var members = await (
            from m in db.GroupMembers.AsNoTracking()
            where m.GroupId == id
            join u in db.Users on new { m.TenantId, m.UserId } equals new { u.TenantId, u.UserId }
            orderby u.DisplayName
            select new { u.UserId, u.JidLocal, u.DisplayName, m.IsOwner }).ToListAsync(ct);

        if (members.All(m => m.UserId != me.UserId)) return Results.NotFound();

        var o = opt.Value;
        return Results.Ok(new GroupDetail(
            g.Id, g.Name, $"{g.RoomName}@{o.MucDomain}", g.OwnerUserId, g.OwnerUserId == me.UserId,
            members.Select(m => new GroupMemberDto(m.UserId, $"{m.JidLocal}@{o.XmppDomain}", m.DisplayName, m.IsOwner)).ToList(),
            g.PhotoPath));
    }

    private static async Task<IResult> AddMembers(
        Guid id, AddMembersRequest req, HttpContext http, CallerResolver caller, ChatDbContext db,
        EjabberdClient ejabberd, IOptions<ChatOptions> opt, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;
        var o = opt.Value;

        var g = await db.Groups.Include(x => x.Members)
            .FirstOrDefaultAsync(x => x.Id == id && x.TenantId == me.TenantId && x.DeletedAt == null, ct);
        if (g is null || g.Members.All(m => m.UserId != me.UserId)) return Results.NotFound();
        if (g.OwnerUserId != me.UserId) return Forbidden("owner_only");

        var existing = g.Members.Select(m => m.UserId).ToHashSet();
        var ids = (req.UserIds ?? []).Where(i => !existing.Contains(i)).Distinct().ToList();
        if (ids.Count == 0) return Results.BadRequest(new { error = "no_new_members" });
        if (!c.Tenant!.GroupsEnabled) return Forbidden("groups_disabled");
        var max = TenantRules.MaxGroupMembers(c.Tenant, o);
        if (existing.Count + ids.Count > max)
            return Results.BadRequest(new { error = "too_many_members", max });

        // Destek hesabı (UserId 0) gruba eklenemez.
        var allowed = await ContactQueries.ContactsOf(db, me.TenantId, me.UserId)
            .Where(u => ids.Contains(u.UserId) && u.UserId != TenantRules.SupportUserId).ToListAsync(ct);
        if (allowed.Count != ids.Count) return Forbidden("member_not_allowed");

        var done = new List<ChatUser>();
        try
        {
            foreach (var u in allowed)
            {
                await ejabberd.SetAffiliationAsync(g.RoomName, o.MucDomain, u.JidLocal, o.XmppDomain, "member", ct);
                done.Add(u);
                await ejabberd.SubscribeRoomAsync(g.RoomName, o.MucDomain, u.JidLocal, o.XmppDomain, u.JidLocal, ct);
            }
            var now = DateTime.UtcNow;
            foreach (var u in allowed)
                g.Members.Add(new GroupMember { GroupId = g.Id, TenantId = me.TenantId, UserId = u.UserId, JoinedAt = now });
            await db.SaveChangesAsync(ct);
        }
        catch
        {
            foreach (var u in done)
            {
                try { await ejabberd.UnsubscribeRoomAsync(g.RoomName, o.MucDomain, u.JidLocal, o.XmppDomain, CancellationToken.None); } catch { }
                try { await ejabberd.SetAffiliationAsync(g.RoomName, o.MucDomain, u.JidLocal, o.XmppDomain, "none", CancellationToken.None); } catch { }
            }
            throw;
        }

        return Results.Ok(new { added = allowed.Count, memberCount = g.Members.Count });
    }

    private static async Task<IResult> RemoveMember(
        Guid id, int userId, HttpContext http, CallerResolver caller, ChatDbContext db,
        EjabberdClient ejabberd, IOptions<ChatOptions> opt, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;
        var o = opt.Value;

        var g = await db.Groups.Include(x => x.Members)
            .FirstOrDefaultAsync(x => x.Id == id && x.TenantId == me.TenantId && x.DeletedAt == null, ct);
        if (g is null || g.Members.All(m => m.UserId != me.UserId)) return Results.NotFound();

        if (userId == g.OwnerUserId) return Results.Json(new { error = "owner_cannot_leave" }, statusCode: StatusCodes.Status409Conflict);
        if (userId != me.UserId && g.OwnerUserId != me.UserId) return Forbidden("owner_only");

        var member = g.Members.FirstOrDefault(m => m.UserId == userId);
        if (member is null) return Results.NotFound();

        var target = await db.Users.AsNoTracking().FirstAsync(u => u.TenantId == me.TenantId && u.UserId == userId, ct);
        try { await ejabberd.UnsubscribeRoomAsync(g.RoomName, o.MucDomain, target.JidLocal, o.XmppDomain, ct); } catch (EjabberdException) { }
        await ejabberd.SetAffiliationAsync(g.RoomName, o.MucDomain, target.JidLocal, o.XmppDomain, "none", ct);
        g.Members.Remove(member);
        await db.SaveChangesAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> Delete(
        Guid id, HttpContext http, CallerResolver caller, ChatDbContext db,
        EjabberdClient ejabberd, AttachmentCleaner cleaner, ILoggerFactory logs, IOptions<ChatOptions> opt, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;

        var g = await db.Groups.Include(x => x.Members)
            .FirstOrDefaultAsync(x => x.Id == id && x.TenantId == me.TenantId && x.DeletedAt == null, ct);
        if (g is null || g.Members.All(m => m.UserId != me.UserId)) return Results.NotFound();
        if (g.OwnerUserId != me.UserId) return Forbidden("owner_only");

        await ejabberd.DestroyRoomAsync(g.RoomName, opt.Value.MucDomain, ct);
        var released = cleaner.QueueGroupPhoto(g, me.UserId);
        g.PhotoPath = null;
        g.DeletedAt = DateTime.UtcNow;
        db.GroupMembers.RemoveRange(g.Members);
        await db.SaveChangesAsync(ct);
        await CleanAsync(released, cleaner, logs, ct);
        return Results.NoContent();
    }

    private static Task<IResult> SetPhoto(
        Guid id, GroupPhotoRequest req, HttpContext http, CallerResolver caller, ChatDbContext db,
        AttachmentCleaner cleaner, ILoggerFactory logs, CancellationToken ct) =>
        ChangePhotoAsync(id, ChatAttachmentPaths.Normalize(req.Path), http, caller, db, cleaner, logs, ct);

    private static Task<IResult> RemovePhoto(
        Guid id, HttpContext http, CallerResolver caller, ChatDbContext db,
        AttachmentCleaner cleaner, ILoggerFactory logs, CancellationToken ct) =>
        ChangePhotoAsync(id, null, http, caller, db, cleaner, logs, ct);

    private static async Task<IResult> ChangePhotoAsync(
        Guid id, string? path, HttpContext http, CallerResolver caller, ChatDbContext db,
        AttachmentCleaner cleaner, ILoggerFactory logs, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;

        var g = await db.Groups.Include(x => x.Members)
            .FirstOrDefaultAsync(x => x.Id == id && x.TenantId == me.TenantId && x.DeletedAt == null, ct);
        if (g is null || g.Members.All(m => m.UserId != me.UserId)) return Results.NotFound();
        if (g.OwnerUserId != me.UserId) return Forbidden("owner_only");
        if (path is not null && !(ChatAttachmentPaths.IsOwnedByTenant(me.TenantId, path) && ChatAttachmentPaths.IsImage(path)))
            return Results.BadRequest(new { error = "invalid_path" });
        if (g.PhotoPath == path) return Results.NoContent();

        var released = cleaner.QueueGroupPhoto(g, me.UserId);
        g.PhotoPath = path;
        await db.SaveChangesAsync(ct);
        await CleanAsync(released, cleaner, logs, ct);
        return Results.NoContent();
    }

    private static async Task CleanAsync(List<Guid> released, AttachmentCleaner cleaner, ILoggerFactory logs, CancellationToken ct)
    {
        if (released.Count == 0) return;
        try
        {
            await cleaner.ProcessAsync(released, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logs.CreateLogger(nameof(GroupEndpoints)).LogError(ex, "group photo cleanup failed");
        }
    }
}

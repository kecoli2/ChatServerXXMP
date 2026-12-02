using System.Security.Cryptography;
using System.Text;
using ChatServer.Api.Data;
using ChatServer.Api.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Endpoints;

public static class AdminEndpoints
{
    public static void Map(WebApplication app)
    {
        var g = app.MapGroup("/admin").AddEndpointFilter(AdminKeyFilter).RequireRateLimiting("admin");
        g.MapPut("/tenants/{tenantId:int}", UpsertTenant);
        g.MapGet("/tenants/{tenantId:int}", GetTenant);
        g.MapPut("/tenants/{tenantId:int}/users/{userId:int}", UpsertUser);
        g.MapGet("/tenants/{tenantId:int}/users", ListUsers);
        g.MapPut("/tenants/{tenantId:int}/users/{userId:int}/contacts", ReplaceContacts);
        g.MapGet("/tenants/{tenantId:int}/users/{userId:int}/contacts", GetContacts);
        g.MapPost("/retention/run", RunRetention);
        g.MapPost("/groups/sync-subscriptions", SyncSubscriptions);
        g.MapPost("/push/check", async (FcmPushSender fcm, CancellationToken ct) => Results.Ok(await fcm.CheckAsync(ct)));
    }

    private static async Task<IResult> RunRetention(RetentionRunner runner, bool? dryRun, int? tenantId, CancellationToken ct) =>
        Results.Ok(await runner.RunAsync(dryRun ?? true, tenantId, ct));

    private static async Task<IResult> SyncSubscriptions(
        int? tenantId, ChatDbContext db, EjabberdClient ejabberd, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var o = chat.Value;
        var groups = await db.Groups.AsNoTracking()
            .Where(g => g.DeletedAt == null && (tenantId == null || g.TenantId == tenantId))
            .Select(g => new { g.Id, g.RoomName })
            .ToListAsync(ct);

        int rooms = 0, subscribed = 0;
        var failed = new List<string>();
        foreach (var g in groups)
        {
            try
            {
                await ejabberd.ChangeRoomOptionAsync(g.RoomName, o.MucDomain, "allow_subscription", "true", ct);
                var members = await (
                    from m in db.GroupMembers.AsNoTracking()
                    where m.GroupId == g.Id
                    join u in db.Users on new { m.TenantId, m.UserId } equals new { u.TenantId, u.UserId }
                    select u.JidLocal).ToListAsync(ct);
                foreach (var local in members)
                {
                    await ejabberd.SubscribeRoomAsync(g.RoomName, o.MucDomain, local, o.XmppDomain, local, ct);
                    subscribed++;
                }
                rooms++;
            }
            catch (EjabberdException ex)
            {
                failed.Add($"{g.Id}: {ex.Message}");
            }
        }
        return Results.Ok(new { rooms, subscribed, failed });
    }

    private static async ValueTask<object?> AdminKeyFilter(EndpointFilterInvocationContext ctx, EndpointFilterDelegate next)
    {
        var configured = ctx.HttpContext.RequestServices.GetRequiredService<IOptions<AdminOptions>>().Value.ApiKey;
        if (string.IsNullOrEmpty(configured))
            return Results.Json(new { error = "admin_api_disabled" }, statusCode: StatusCodes.Status503ServiceUnavailable);

        var provided = ctx.HttpContext.Request.Headers["X-Admin-Key"].ToString();
        var a = SHA256.HashData(Encoding.UTF8.GetBytes(provided));
        var b = SHA256.HashData(Encoding.UTF8.GetBytes(configured));
        if (!CryptographicOperations.FixedTimeEquals(a, b))
            return Results.Unauthorized();

        return await next(ctx);
    }

    private static async Task<IResult> UpsertTenant(
        int tenantId, TenantUpsert req, ChatDbContext db, IOptions<ChatOptions> opt, CancellationToken ct)
    {
        var name = req.Name?.Trim() ?? "";
        if (name.Length is 0 or > 200) return Results.BadRequest(new { error = "invalid_name" });
        if (req.RetentionDays is < 1) return Results.BadRequest(new { error = "invalid_retention_days" });

        var now = DateTime.UtcNow;
        var t = await db.Tenants.FindAsync([tenantId], ct);
        if (t is null)
        {
            t = new Tenant
            {
                Id = tenantId,
                CreatedAt = now,
                RetentionDays = req.RetentionDays ?? opt.Value.DefaultRetentionDays
            };
            db.Tenants.Add(t);
        }
        else if (req.RetentionDays is not null)
        {
            t.RetentionDays = req.RetentionDays.Value;
        }
        t.Name = name;
        if (req.IsActive is not null) t.IsActive = req.IsActive.Value;
        t.UpdatedAt = now;
        await db.SaveChangesAsync(ct);
        return Results.Ok(new { t.Id, t.Name, t.RetentionDays, t.IsActive });
    }

    private static async Task<IResult> GetTenant(int tenantId, ChatDbContext db, CancellationToken ct)
    {
        var t = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(x => x.Id == tenantId, ct);
        return t is null ? Results.NotFound() : Results.Ok(new { t.Id, t.Name, t.RetentionDays, t.IsActive });
    }

    private static async Task<IResult> UpsertUser(
        int tenantId, int userId, UserUpsert req, ChatDbContext db, CancellationToken ct)
    {
        var name = req.DisplayName?.Trim() ?? "";
        if (name.Length is 0 or > 200) return Results.BadRequest(new { error = "invalid_display_name" });
        if (!await db.Tenants.AnyAsync(t => t.Id == tenantId, ct)) return Results.NotFound(new { error = "tenant_not_found" });

        var now = DateTime.UtcNow;
        var u = await db.Users.FirstOrDefaultAsync(x => x.TenantId == tenantId && x.UserId == userId, ct);
        if (u is null)
        {
            u = new ChatUser
            {
                TenantId = tenantId,
                UserId = userId,
                JidLocal = Jid.Local(tenantId, userId),
                CreatedAt = now
            };
            db.Users.Add(u);
        }
        u.DisplayName = name;
        u.Role = req.Role;
        u.PhotoPath = req.PhotoPath;
        if (req.IsActive is not null) u.IsActive = req.IsActive.Value;
        u.UpdatedAt = now;
        await db.SaveChangesAsync(ct);
        return Results.Ok(new { u.TenantId, u.UserId, u.JidLocal, u.DisplayName, u.Role, u.IsActive });
    }

    private static async Task<IResult> ListUsers(int tenantId, ChatDbContext db, CancellationToken ct)
    {
        var rows = await db.Users.AsNoTracking()
            .Where(u => u.TenantId == tenantId)
            .OrderBy(u => u.DisplayName)
            .Select(u => new { u.UserId, u.JidLocal, u.DisplayName, u.Role, u.IsActive, u.XmppRegistered })
            .ToListAsync(ct);
        return Results.Ok(rows);
    }

    private static async Task<IResult> ReplaceContacts(
        int tenantId, int userId, ContactsReplace req, ChatDbContext db, RosterSyncService roster, CancellationToken ct)
    {
        var user = await db.Users.FirstOrDefaultAsync(u => u.TenantId == tenantId && u.UserId == userId, ct);
        if (user is null)
            return Results.NotFound(new { error = "user_not_found" });

        var wanted = (req.ContactUserIds ?? []).Where(i => i != userId).Distinct().ToList();
        var known = await db.Users.Where(u => u.TenantId == tenantId && wanted.Contains(u.UserId))
            .Select(u => u.UserId).ToListAsync(ct);
        var unknown = wanted.Except(known).ToList();
        if (unknown.Count > 0) return Results.BadRequest(new { error = "unknown_users", userIds = unknown });

        var current = await db.ContactRules.Where(r => r.TenantId == tenantId && r.UserId == userId).ToListAsync(ct);
        db.ContactRules.RemoveRange(current.Where(r => r.Source == "admin" && !wanted.Contains(r.ContactUserId)));
        var have = current.Select(r => r.ContactUserId).ToHashSet();
        foreach (var id in wanted.Where(i => !have.Contains(i)))
            db.ContactRules.Add(new ContactRule { TenantId = tenantId, UserId = userId, ContactUserId = id });

        if (req.Mutual)
        {
            var reverseHave = await db.ContactRules
                .Where(r => r.TenantId == tenantId && r.ContactUserId == userId && wanted.Contains(r.UserId))
                .Select(r => r.UserId).ToListAsync(ct);
            foreach (var id in wanted.Except(reverseHave))
                db.ContactRules.Add(new ContactRule { TenantId = tenantId, UserId = id, ContactUserId = userId });
        }

        await db.SaveChangesAsync(ct);
        await roster.SyncAsync(user, force: true, ct);
        return Results.Ok(new { count = wanted.Count });
    }

    private static async Task<IResult> GetContacts(int tenantId, int userId, ChatDbContext db, CancellationToken ct)
    {
        var ids = await db.ContactRules.AsNoTracking()
            .Where(r => r.TenantId == tenantId && r.UserId == userId)
            .Select(r => r.ContactUserId).OrderBy(i => i).ToListAsync(ct);
        return Results.Ok(ids);
    }
}

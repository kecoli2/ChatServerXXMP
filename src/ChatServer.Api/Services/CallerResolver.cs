using System.Security.Claims;
using ChatServer.Api.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Services;

public readonly record struct CallerResult(ChatUser? User, IResult? Error);

public sealed class CallerResolver(ChatDbContext db, IOptions<RepzoneAuthOptions> auth)
{
    public async Task<CallerResult> ResolveAsync(ClaimsPrincipal principal, CancellationToken ct)
    {
        var o = auth.Value;
        if (!int.TryParse(principal.FindFirstValue(o.UserIdClaim), out var userId) ||
            !int.TryParse(principal.FindFirstValue(o.TenantIdClaim), out var tenantId))
            return new CallerResult(null, Results.Unauthorized());

        var user = await db.Users.FirstOrDefaultAsync(u => u.TenantId == tenantId && u.UserId == userId, ct);
        var tenantActive = await db.Tenants.AsNoTracking().AnyAsync(t => t.Id == tenantId && t.IsActive, ct);
        if (user is null || !user.IsActive || !tenantActive)
            return new CallerResult(null, Results.Json(new { error = "chat_not_enabled" }, statusCode: StatusCodes.Status403Forbidden));

        return new CallerResult(user, null);
    }
}

public static class Jid
{
    public static string Local(int tenantId, int userId) => $"t{tenantId}u{userId}";
}

public static class ContactQueries
{
    public static IQueryable<ChatUser> ContactsOf(ChatDbContext db, int tenantId, int userId) =>
        from r in db.ContactRules
        where r.TenantId == tenantId && r.UserId == userId
        join u in db.Users on new { r.TenantId, UserId = r.ContactUserId } equals new { u.TenantId, u.UserId }
        where u.IsActive
        select u;
}

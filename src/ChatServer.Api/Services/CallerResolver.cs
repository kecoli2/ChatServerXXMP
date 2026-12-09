using System.Security.Claims;
using ChatServer.Api.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Services;

public readonly record struct CallerResult(ChatUser? User, IResult? Error, Tenant? Tenant = null);

public sealed class CallerResolver(
    ChatDbContext db, IOptions<RepzoneAuthOptions> auth, IOptions<RepzoneApiOptions> api,
    IOptions<ChatOptions> chat, DirectorySyncService directory)
{
    private static readonly CallerResult NotEnabled = new(null,
        Results.Json(new { error = "chat_not_enabled" }, statusCode: StatusCodes.Status403Forbidden));

    public async Task<CallerResult> ResolveAsync(HttpContext http, CancellationToken ct, bool refreshContacts = false)
    {
        var o = auth.Value;
        var principal = http.User;
        if (!int.TryParse(principal.FindFirstValue(o.UserIdClaim), out var userId) ||
            !int.TryParse(principal.FindFirstValue(o.TenantIdClaim), out var tenantId) ||
            userId <= TenantRules.SupportUserId)
            return new CallerResult(null, Results.Unauthorized());

        ChatUser? user = null;
        Tenant? tenant = null;
        for (var attempt = 0; attempt < 2; attempt++)
        {
            try
            {
                (tenant, user) = await LoadOrProvisionAsync(principal, tenantId, userId, ct);
                break;
            }
            catch (DbUpdateException) when (attempt == 0)
            {
                db.ChangeTracker.Clear();
            }
        }

        if (user is null || tenant is null || !user.IsActive || user.BlockedAt is not null || !tenant.IsActive) return NotEnabled;

        var bearer = http.Request.Headers.Authorization.ToString();
        bearer = bearer.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? bearer[7..].Trim() : null!;
        await directory.SyncAsync(user, bearer, refreshContacts, ct);
        return new CallerResult(user, null, tenant);
    }

    private async Task<(Tenant? Tenant, ChatUser? User)> LoadOrProvisionAsync(
        ClaimsPrincipal principal, int tenantId, int userId, CancellationToken ct)
    {
        var o = auth.Value;
        var provision = api.Value.AutoProvision;
        var now = DateTime.UtcNow;

        var tenant = await db.Tenants.FirstOrDefaultAsync(t => t.Id == tenantId, ct);
        if (tenant is null)
        {
            if (!provision) return (null, null);
            tenant = new Tenant
            {
                Id = tenantId,
                Name = $"Tenant {tenantId}",
                RetentionDays = chat.Value.DefaultRetentionDays,
                IsActive = true,
                CreatedAt = now,
                UpdatedAt = now
            };
            db.Tenants.Add(tenant);
        }

        var fullName = principal.FindFirstValue(o.FullNameClaim)?.Trim();
        var role = principal.FindFirstValue(o.RoleClaim);
        var photo = principal.FindFirstValue(o.PhotoPathClaim);

        int? representativeId = int.TryParse(principal.FindFirstValue(o.RepresentativeIdClaim), out var parsed) && parsed > 0
            ? parsed
            : null;

        var user = await db.Users.FirstOrDefaultAsync(u => u.TenantId == tenantId && u.UserId == userId, ct);
        if (user is null)
        {
            if (!provision) return (tenant, null);
            user = new ChatUser
            {
                TenantId = tenantId,
                UserId = userId,
                JidLocal = Jid.Local(tenantId, userId),
                DisplayName = string.IsNullOrWhiteSpace(fullName) ? $"User {userId}" : fullName,
                Role = role,
                PhotoPath = string.IsNullOrWhiteSpace(photo) ? null : photo,
                RepresentativeId = representativeId,
                IsActive = true,
                CreatedAt = now,
                UpdatedAt = now
            };
            db.Users.Add(user);
        }
        else if (provision)
        {
            if (!string.IsNullOrWhiteSpace(fullName) && user.DisplayName != fullName)
            {
                user.DisplayName = fullName;
                user.UpdatedAt = now;
            }
            if (!string.IsNullOrWhiteSpace(role) && user.Role != role)
            {
                user.Role = role;
                user.UpdatedAt = now;
            }
            if (!string.IsNullOrWhiteSpace(photo) && user.PhotoPath != photo)
            {
                user.PhotoPath = photo;
                user.UpdatedAt = now;
            }
        }

        if (representativeId is not null && user.RepresentativeId != representativeId)
        {
            user.RepresentativeId = representativeId;
            user.UpdatedAt = now;
        }

        if (db.ChangeTracker.HasChanges()) await db.SaveChangesAsync(ct);
        return (tenant, user);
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
        where u.IsActive && u.BlockedAt == null
        select u;
}

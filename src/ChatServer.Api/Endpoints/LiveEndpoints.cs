using ChatServer.Api.Data;
using ChatServer.Api.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Endpoints;

public static class LiveEndpoints
{
    public static void Map(WebApplication app)
    {
        var options = app.Services.GetRequiredService<IOptions<LiveOptions>>().Value;
        if (!options.Enabled) return;
        if (!string.IsNullOrWhiteSpace(options.StudioApiBaseUrl))
            app.MapPost("/studio/live/session", StudioSession).RequireRateLimiting("session");
        var g = app.MapGroup("/chat/live").RequireAuthorization().RequireRateLimiting("chat");
        g.MapPost("/publisher", Publisher).RequireRateLimiting("session");
        g.MapPost("/watch", Watch).RequireRateLimiting("session");
    }

    private static async Task<IResult> StudioSession(
        StudioLiveRequest body, HttpContext http, StudioAccessClient studio, LiveChannelService channels,
        ChatDbContext db, EjabberdClient ejabberd, XmppTokenService tokens, IOptions<ChatOptions> chat, CancellationToken ct)
    {
        var bearer = Bearer(http);
        if (bearer.Length == 0 || body.TenantId <= 0) return Results.Unauthorized();

        var access = await studio.CheckTenantAsync(bearer, body.TenantId, ct);
        if (access == StudioAccess.Unauthorized) return Results.Unauthorized();
        if (access == StudioAccess.Forbidden)
            return Results.Json(new { error = "forbidden" }, statusCode: StatusCodes.Status403Forbidden);
        if (access == StudioAccess.Unavailable)
            return Results.Json(new { error = "studio_unavailable" }, statusCode: StatusCodes.Status502BadGateway);

        var tenant = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == body.TenantId, ct);
        if (tenant is not { IsActive: true })
            return Results.Json(new { error = "tenant_unavailable" }, statusCode: StatusCodes.Status404NotFound);

        var users = await db.Users.AsNoTracking()
            .Where(u => u.TenantId == tenant.Id && u.UserId > TenantRules.SupportUserId && u.IsActive && u.BlockedAt == null)
            .OrderBy(u => u.DisplayName)
            .ToListAsync(ct);

        var local = $"t{tenant.Id}live";
        var jid = $"{local}@{chat.Value.XmppDomain}";
        await ejabberd.EnsureAccountAsync(local, chat.Value.XmppDomain, ct);
        await channels.SyncWatchesAsync(tenant.Id, jid, users.Select(u => u.UserId).ToList(), ct);
        var (token, expiresAt) = tokens.Issue(jid);

        return Results.Ok(new StudioLiveResponse(jid, token, expiresAt, chat.Value.WebSocketUrl, chat.Value.XmppDomain,
            channels.Service, LiveChannelService.ItemId, tenant.Id, users
                .Select(u => new StudioLiveChannelDto(u.UserId, u.RepresentativeId, u.DisplayName, u.Role, u.PhotoPath,
                    channels.NodeOf(tenant.Id, u.UserId)))
                .ToList()));
    }

    private static string Bearer(HttpContext http)
    {
        var header = http.Request.Headers.Authorization.ToString();
        return header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? header[7..].Trim() : "";
    }

    private static async Task<IResult> Publisher(
        HttpContext http, CallerResolver caller, LiveChannelService channels, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;
        await channels.EnsurePublisherAsync(me.TenantId, me.UserId, ct);
        return Results.Ok(new LivePublisherResponse(channels.Service, channels.NodeOf(me.TenantId, me.UserId), LiveChannelService.ItemId));
    }

    private static async Task<IResult> Watch(
        HttpContext http, CallerResolver caller, LiveChannelService channels, RepzoneDirectoryClient directory,
        ChatDbContext db, IOptions<LiveOptions> live, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;

        var team = await directory.GetTeamAsync(Bearer(http), ct, live.Value.TeamPath);
        if (team is null)
            return Results.Json(new { error = "team_unavailable" }, statusCode: StatusCodes.Status502BadGateway);

        var members = team
            .Where(t => t.UserId != me.UserId && t.UserId > TenantRules.SupportUserId && (t.TenantId is null || t.TenantId == me.TenantId))
            .GroupBy(t => t.UserId).Select(g => g.First()).ToList();
        var ids = members.Select(m => m.UserId).ToList();
        var blocked = await db.Users.AsNoTracking()
            .Where(u => u.TenantId == me.TenantId && ids.Contains(u.UserId) && (!u.IsActive || u.BlockedAt != null))
            .Select(u => u.UserId).ToListAsync(ct);
        members.RemoveAll(m => blocked.Contains(m.UserId));

        await channels.SyncWatchesAsync(me.TenantId, channels.JidOf(me.TenantId, me.UserId), members.Select(m => m.UserId).ToList(), ct);

        return Results.Ok(new LiveWatchResponse(channels.Service, LiveChannelService.ItemId, members
            .OrderBy(m => m.DisplayName)
            .Select(m => new LiveChannelDto(m.UserId, m.RepresentativeId, m.DisplayName, channels.NodeOf(me.TenantId, m.UserId)))
            .ToList()));
    }
}

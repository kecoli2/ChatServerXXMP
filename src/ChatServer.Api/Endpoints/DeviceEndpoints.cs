using System.Security.Cryptography;
using ChatServer.Api.Data;
using ChatServer.Api.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Endpoints;

public static class DeviceEndpoints
{
    public static void Map(WebApplication app)
    {
        var g = app.MapGroup("/chat/devices").RequireAuthorization().RequireRateLimiting("chat");
        g.MapGet("", List);
        g.MapPost("", Register);
        g.MapDelete("/{id:guid}", Delete);
    }

    private static string RandomHex(int bytes) => Convert.ToHexString(RandomNumberGenerator.GetBytes(bytes)).ToLowerInvariant();

    private static async Task<IResult> List(
        HttpContext http, CallerResolver caller, ChatDbContext db, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http.User, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;

        var rows = await db.Devices.AsNoTracking()
            .Where(d => d.TenantId == me.TenantId && d.UserId == me.UserId)
            .OrderBy(d => d.CreatedAt)
            .Select(d => new DeviceDto(d.Id, d.Platform, d.CreatedAt, d.LastPushAt))
            .ToListAsync(ct);
        return Results.Ok(rows);
    }

    private static async Task<IResult> Register(
        DeviceRegisterRequest req, HttpContext http, CallerResolver caller, ChatDbContext db,
        IOptions<PushOptions> push, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http.User, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;
        var o = push.Value;

        var platform = req.Platform?.Trim().ToLowerInvariant() ?? "";
        if (platform is not ("android" or "ios"))
            return Results.BadRequest(new { error = "invalid_platform" });
        var token = req.FcmToken?.Trim() ?? "";
        if (token.Length is 0 or > 512)
            return Results.BadRequest(new { error = "invalid_token" });

        var now = DateTime.UtcNow;
        var device = await db.Devices.FirstOrDefaultAsync(d => d.FcmToken == token, ct);
        var created = false;

        if (device is null)
        {
            var count = await db.Devices.CountAsync(d => d.TenantId == me.TenantId && d.UserId == me.UserId, ct);
            if (count >= o.MaxDevicesPerUser)
                return Results.BadRequest(new { error = "too_many_devices", max = o.MaxDevicesPerUser });

            device = new Device
            {
                Id = Guid.NewGuid(),
                FcmToken = token,
                PushNode = RandomHex(16),
                PushSecret = RandomHex(24),
                CreatedAt = now
            };
            db.Devices.Add(device);
            created = true;
        }
        else if (device.TenantId != me.TenantId || device.UserId != me.UserId)
        {
            device.PushNode = RandomHex(16);
            device.PushSecret = RandomHex(24);
            device.LastPushAt = null;
        }

        device.TenantId = me.TenantId;
        device.UserId = me.UserId;
        device.Platform = platform;
        device.UpdatedAt = now;
        await db.SaveChangesAsync(ct);

        var body = new DeviceRegisterResponse(device.Id, o.Component.Domain, device.PushNode, device.PushSecret);
        return created ? Results.Created($"/chat/devices/{device.Id}", body) : Results.Ok(body);
    }

    private static async Task<IResult> Delete(
        Guid id, HttpContext http, CallerResolver caller, ChatDbContext db, CancellationToken ct)
    {
        var c = await caller.ResolveAsync(http.User, ct);
        if (c.Error is not null) return c.Error;
        var me = c.User!;

        var device = await db.Devices.FirstOrDefaultAsync(
            d => d.Id == id && d.TenantId == me.TenantId && d.UserId == me.UserId, ct);
        if (device is null) return Results.NotFound();

        db.Devices.Remove(device);
        await db.SaveChangesAsync(ct);
        return Results.NoContent();
    }
}

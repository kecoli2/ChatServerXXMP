using System.Security.Cryptography;
using System.Text;
using ChatServer.Api.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Services;

public enum PublishOutcome
{
    Accepted,
    ItemNotFound,
    Forbidden
}

public sealed record PushNotification(string Node, string? Secret, string? MessageCount, string? SenderJid);

public sealed class PushDispatcher(
    IServiceScopeFactory scopes, IPushSender sender, IOptions<PushOptions> options, ILogger<PushDispatcher> log)
{
    public async Task<PublishOutcome> HandleAsync(PushNotification n, CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ChatDbContext>();

        var device = await db.Devices.FirstOrDefaultAsync(d => d.PushNode == n.Node, ct);
        if (device is null) return PublishOutcome.ItemNotFound;

        var provided = Encoding.UTF8.GetBytes(n.Secret ?? "");
        var expected = Encoding.UTF8.GetBytes(device.PushSecret);
        if (provided.Length != expected.Length || !CryptographicOperations.FixedTimeEquals(provided, expected))
            return PublishOutcome.Forbidden;

        string? title = null;
        var senderLocal = n.SenderJid?.Split('@')[0];
        if (!string.IsNullOrEmpty(senderLocal))
        {
            title = await db.Users.AsNoTracking()
                .Where(u => u.TenantId == device.TenantId && u.JidLocal == senderLocal)
                .Select(u => u.DisplayName)
                .FirstOrDefaultAsync(ct);
        }

        var o = options.Value;
        var data = new Dictionary<string, string>
        {
            ["type"] = "chat",
            ["sender"] = n.SenderJid ?? "",
            ["count"] = n.MessageCount ?? "1"
        };
        var message = new PushMessage(device.FcmToken, title ?? o.DefaultTitle, o.DefaultBody, data);

        switch (await sender.SendAsync(message, ct))
        {
            case PushResult.Sent:
                device.LastPushAt = DateTime.UtcNow;
                await db.SaveChangesAsync(ct);
                return PublishOutcome.Accepted;
            case PushResult.InvalidToken:
                db.Devices.Remove(device);
                await db.SaveChangesAsync(ct);
                log.LogInformation("removed device {Device}: FCM token is no longer valid", device.Id);
                return PublishOutcome.ItemNotFound;
            case PushResult.NotConfigured:
                log.LogWarning("push notification received but FCM is not configured");
                return PublishOutcome.Accepted;
            default:
                return PublishOutcome.Accepted;
        }
    }
}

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
    IServiceScopeFactory scopes, IPushSender sender, IOptions<PushOptions> options,
    IOptions<ChatOptions> chat, ILogger<PushDispatcher> log)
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

        var o = options.Value;
        var message = await BuildMessageAsync(db, device, n, o, ct);
        if (message is null) return PublishOutcome.Accepted;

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

    private async Task<PushMessage?> BuildMessageAsync(
        ChatDbContext db, Device device, PushNotification n, PushOptions o, CancellationToken ct)
    {
        var (local, domain, resource) = ParseJid(n.SenderJid);
        var data = new Dictionary<string, string>
        {
            ["sender"] = n.SenderJid ?? "",
            ["count"] = n.MessageCount ?? "1"
        };

        if (domain is not null && string.Equals(domain, chat.Value.MucDomain, StringComparison.OrdinalIgnoreCase))
        {
            if (resource is not null && resource == Jid.Local(device.TenantId, device.UserId)) return null;

            var group = local is null ? null : await db.Groups.AsNoTracking()
                .FirstOrDefaultAsync(g => g.RoomName == local && g.TenantId == device.TenantId && g.DeletedAt == null, ct);

            string? senderName = null;
            if (!string.IsNullOrEmpty(resource))
            {
                senderName = await db.Users.AsNoTracking()
                    .Where(u => u.TenantId == device.TenantId && u.JidLocal == resource)
                    .Select(u => u.DisplayName)
                    .FirstOrDefaultAsync(ct);
            }

            data["type"] = "groupchat";
            if (group is not null) data["groupId"] = group.Id.ToString();
            var body = senderName is null ? o.DefaultBody : $"{senderName}: {o.DefaultBody}";
            return new PushMessage(device.FcmToken, group?.Name ?? o.DefaultTitle, body, data);
        }

        string? title = null;
        if (!string.IsNullOrEmpty(local))
        {
            title = await db.Users.AsNoTracking()
                .Where(u => u.TenantId == device.TenantId && u.JidLocal == local)
                .Select(u => u.DisplayName)
                .FirstOrDefaultAsync(ct);
        }

        data["type"] = "chat";
        return new PushMessage(device.FcmToken, title ?? o.DefaultTitle, o.DefaultBody, data);
    }

    private static (string? Local, string? Domain, string? Resource) ParseJid(string? jid)
    {
        if (string.IsNullOrEmpty(jid)) return (null, null, null);
        var slash = jid.IndexOf('/');
        var bare = slash < 0 ? jid : jid[..slash];
        var resource = slash < 0 ? null : jid[(slash + 1)..];
        var at = bare.IndexOf('@');
        return at < 0 ? (null, bare, resource) : (bare[..at], bare[(at + 1)..], resource);
    }
}

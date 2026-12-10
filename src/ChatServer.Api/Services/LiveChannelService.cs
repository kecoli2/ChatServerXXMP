using System.Security.Cryptography;
using System.Text;
using System.Xml.Linq;
using Microsoft.Extensions.Options;
using Npgsql;

namespace ChatServer.Api.Services;

public sealed class LiveChannelService(
    XmppPushComponent component, IOptions<LiveOptions> live, IOptions<ChatOptions> chat,
    IOptions<PushOptions> push, IConfiguration config)
{
    private static readonly XNamespace PubSub = "http://jabber.org/protocol/pubsub";
    private static readonly XNamespace Owner = "http://jabber.org/protocol/pubsub#owner";

    public const string ItemId = "state";

    public string Service => string.IsNullOrWhiteSpace(live.Value.PubSubDomain)
        ? $"pubsub.{chat.Value.XmppDomain}"
        : live.Value.PubSubDomain;

    public string NodeOf(int tenantId, int userId)
    {
        var key = Encoding.UTF8.GetBytes(push.Value.Component.Secret);
        var hash = HMACSHA256.HashData(key, Encoding.UTF8.GetBytes($"live:{tenantId}:{userId}"));
        return "live-" + Convert.ToHexString(hash, 0, 16).ToLowerInvariant();
    }

    public string JidOf(int tenantId, int userId) => $"{Jid.Local(tenantId, userId)}@{chat.Value.XmppDomain}";

    public async Task EnsurePublisherAsync(int tenantId, int userId, CancellationToken ct)
    {
        var node = NodeOf(tenantId, userId);
        await CreateAsync(node, ct);
        await AffiliateAsync(node, JidOf(tenantId, userId), "publisher", ct);
    }

    public async Task SyncWatchesAsync(int tenantId, string viewer, IReadOnlyCollection<int> userIds, CancellationToken ct)
    {
        var wanted = userIds.ToDictionary(id => NodeOf(tenantId, id));
        var current = await WatchedNodesAsync(viewer, ct);
        var options = new ParallelOptions { MaxDegreeOfParallelism = 16, CancellationToken = ct };

        await Parallel.ForEachAsync(wanted.Keys.Where(n => !current.Contains(n)), options, async (node, token) =>
        {
            await CreateAsync(node, token);
            await AffiliateAsync(node, viewer, "member", token);
            await SubscribeAsync(node, viewer, "subscribed", token);
        });

        await Parallel.ForEachAsync(current.Where(n => !wanted.ContainsKey(n)), options, async (node, token) =>
        {
            await SubscribeAsync(node, viewer, "none", token);
            await AffiliateAsync(node, viewer, "none", token);
        });
    }

    private async Task<HashSet<string>> WatchedNodesAsync(string jid, CancellationToken ct)
    {
        var cs = config.GetConnectionString("ChatDb")
                 ?? throw new InvalidOperationException("ConnectionStrings:ChatDb is not configured");
        await using var conn = new NpgsqlConnection(cs);
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(
            "SELECT n.node FROM pubsub_state s JOIN pubsub_node n ON n.nodeid = s.nodeid " +
            "WHERE n.host = @host AND s.jid = @jid AND s.affiliation = 'm' AND s.subscriptions <> ''", conn);
        cmd.Parameters.AddWithValue("@host", Service);
        cmd.Parameters.AddWithValue("@jid", jid);
        var nodes = new HashSet<string>();
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct)) nodes.Add(reader.GetString(0));
        return nodes;
    }

    private async Task CreateAsync(string node, CancellationToken ct)
    {
        var reply = await component.RequestAsync(Service,
            new XElement(PubSub + "pubsub", new XElement(PubSub + "create", new XAttribute("node", node))), ct);
        if (!reply.Ok && reply.Error != "conflict")
            throw new EjabberdException($"pubsub create failed: {reply.Error}");
    }

    private async Task AffiliateAsync(string node, string jid, string affiliation, CancellationToken ct)
    {
        var reply = await component.RequestAsync(Service,
            new XElement(Owner + "pubsub", new XElement(Owner + "affiliations", new XAttribute("node", node),
                new XElement(Owner + "affiliation", new XAttribute("jid", jid), new XAttribute("affiliation", affiliation)))), ct);
        if (!reply.Ok)
            throw new EjabberdException($"pubsub affiliation failed: {reply.Error}");
    }

    private async Task SubscribeAsync(string node, string jid, string subscription, CancellationToken ct)
    {
        var reply = await component.RequestAsync(Service,
            new XElement(Owner + "pubsub", new XElement(Owner + "subscriptions", new XAttribute("node", node),
                new XElement(Owner + "subscription", new XAttribute("jid", jid), new XAttribute("subscription", subscription)))), ct);
        if (!reply.Ok)
            throw new EjabberdException($"pubsub subscription failed: {reply.Error}");
    }
}

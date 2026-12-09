using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace ChatServer.Api.Services;

public sealed class EjabberdException(string message) : Exception(message);

public sealed record RosterItem(string Jid, string Nick, string Subscription);

/// <summary>connected_users_info satırı. Jid tam JID'dir (yerel@alan/kaynak).</summary>
public sealed record ConnectedSession(
    string Jid, string Connection, string? Ip, int Port, int Priority, string Node, int Uptime,
    string Status, string Resource, string? Statustext)
{
    public string Local => Jid.Split('@')[0];
}

public sealed class EjabberdClient(HttpClient http, ILogger<EjabberdClient> log)
{
    private sealed record Reply(HttpStatusCode Status, string Body)
    {
        public bool Ok => (int)Status is >= 200 and < 300;
    }

    public async Task<bool> StatusAsync(CancellationToken ct = default)
    {
        var r = await PostAsync("status", new { }, ct);
        return r.Ok;
    }

    public async Task<bool> AccountExistsAsync(string user, string host, CancellationToken ct = default)
    {
        var r = await PostAsync("check_account", new { user, host }, ct);
        return r.Ok && r.Body.Trim() == "0";
    }

    public async Task RegisterAsync(string user, string host, CancellationToken ct = default)
    {
        var password = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
        var r = await PostAsync("register", new { user, host, password }, ct);
        if (!r.Ok && r.Status != HttpStatusCode.Conflict)
            throw new EjabberdException($"register failed: {(int)r.Status} {r.Body}");
    }

    public async Task EnsureAccountAsync(string user, string host, CancellationToken ct = default)
    {
        if (!await AccountExistsAsync(user, host, ct))
            await RegisterAsync(user, host, ct);
    }

    public async Task RemoveArchiveWithPeerAsync(string user, string host, string peer, CancellationToken ct = default)
    {
        var r = await PostAsync("remove_mam_for_user_with_peer", new { user, host, with = peer }, ct);
        if (!r.Ok)
            throw new EjabberdException($"remove_mam_for_user_with_peer failed: {(int)r.Status} {r.Body}");
    }

    /// <summary>Sunucu adına bir stanza gönderir (from: herhangi bir yerel JID).</summary>
    public async Task SendStanzaAsync(string from, string to, string stanza, CancellationToken ct = default)
    {
        var r = await PostAsync("send_stanza", new { from, to, stanza }, ct);
        if (!r.Ok)
            throw new EjabberdException($"send_stanza failed: {(int)r.Status} {r.Body}");
    }

    public Task CreateRoomAsync(string room, string mucService, string host, string title, CancellationToken ct = default) =>
        RescodeAsync("create_room_with_opts", new
        {
            name = room,
            service = mucService,
            host,
            options = new[]
            {
                new { name = "title", value = title },
                new { name = "persistent", value = "true" },
                new { name = "members_only", value = "true" },
                new { name = "public", value = "false" },
                new { name = "public_list", value = "false" },
                new { name = "anonymous", value = "false" },
                new { name = "mam", value = "true" },
                new { name = "allow_subscription", value = "true" },
            }
        }, ct);

    public const string MessagesNode = "urn:xmpp:mucsub:nodes:messages";

    public async Task SubscribeRoomAsync(string room, string mucService, string user, string host, string nick, CancellationToken ct = default)
    {
        var r = await PostAsync("subscribe_room",
            new { user, host, nick, room, service = mucService, nodes = new[] { MessagesNode } }, ct);
        if (!r.Ok)
            throw new EjabberdException($"subscribe_room failed: {(int)r.Status} {r.Body}");
    }

    public Task UnsubscribeRoomAsync(string room, string mucService, string user, string host, CancellationToken ct = default) =>
        RescodeAsync("unsubscribe_room", new { user, host, room, service = mucService }, ct);

    public Task ChangeRoomOptionAsync(string room, string mucService, string option, string value, CancellationToken ct = default) =>
        RescodeAsync("change_room_option", new { room, service = mucService, option, value }, ct);

    public Task SetAffiliationAsync(string room, string mucService, string user, string host, string affiliation, CancellationToken ct = default) =>
        RescodeAsync("set_room_affiliation", new { room, service = mucService, user, host, affiliation }, ct);

    public Task DestroyRoomAsync(string room, string mucService, CancellationToken ct = default) =>
        RescodeAsync("destroy_room", new { name = room, service = mucService }, ct);

    public async Task<List<RosterItem>> GetRosterAsync(string user, string host, CancellationToken ct = default)
    {
        var r = await PostAsync("get_roster", new { user, host }, ct);
        if (!r.Ok)
            throw new EjabberdException($"get_roster failed: {(int)r.Status} {r.Body}");
        return JsonSerializer.Deserialize<List<RosterItem>>(r.Body, new JsonSerializerOptions(JsonSerializerDefaults.Web)) ?? [];
    }

    public Task AddRosterItemAsync(string localUser, string user, string host, string nick, string subs, CancellationToken ct = default) =>
        RescodeAsync("add_rosteritem", new { localuser = localUser, localhost = host, user, host, nick, groups = Array.Empty<string>(), subs }, ct);

    public Task DeleteRosterItemAsync(string localUser, string user, string host, CancellationToken ct = default) =>
        RescodeAsync("delete_rosteritem", new { localuser = localUser, localhost = host, user, host }, ct);

    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    /// <summary>Sunucudaki tüm bağlı oturumlar (yönetim ekranı; tenant süzmesi çağıranda).</summary>
    public async Task<List<ConnectedSession>> ConnectedSessionsAsync(CancellationToken ct = default)
    {
        var r = await PostAsync("connected_users_info", new { }, ct);
        if (!r.Ok)
            throw new EjabberdException($"connected_users_info failed: {(int)r.Status} {r.Body}");
        return JsonSerializer.Deserialize<List<ConnectedSession>>(r.Body, Web) ?? [];
    }

    /// <summary>Kullanıcının bütün oturumlarını kapatır; düşürülen oturum sayısını döner.</summary>
    public async Task<int> KickUserAsync(string user, string host, CancellationToken ct = default)
    {
        var r = await PostAsync("kick_user", new { user, host }, ct);
        if (!r.Ok)
            throw new EjabberdException($"kick_user failed: {(int)r.Status} {r.Body}");
        // 24.06+: "Kicked sessions: N" (restuple metni) veya eski sürümlerde düz sayı.
        var digits = new string(r.Body.Where(char.IsDigit).ToArray());
        return int.TryParse(digits, out var n) ? n : 0;
    }

    /// <summary>Hesabı engeller: oturumları düşürür, yeni girişi (JWT dahil) reddeder. mod_private gerekir.</summary>
    public Task BanAsync(string user, string host, string reason, CancellationToken ct = default) =>
        RescodeAsync("ban_account", new { user, host, reason }, ct);

    public Task UnbanAsync(string user, string host, CancellationToken ct = default) =>
        RescodeAsync("unban_account", new { user, host }, ct);

    private async Task RescodeAsync(string command, object body, CancellationToken ct)
    {
        var r = await PostAsync(command, body, ct);
        if (!r.Ok || r.Body.Trim() != "0")
            throw new EjabberdException($"{command} failed: {(int)r.Status} {r.Body}");
    }

    private async Task<Reply> PostAsync(string command, object body, CancellationToken ct)
    {
        try
        {
            using var content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
            using var resp = await http.PostAsync(command, content, ct);
            var text = await resp.Content.ReadAsStringAsync(ct);
            return new Reply(resp.StatusCode, text);
        }
        catch (HttpRequestException ex)
        {
            log.LogError(ex, "ejabberd api unreachable ({Command})", command);
            throw new EjabberdException($"{command}: ejabberd api unreachable");
        }
    }
}

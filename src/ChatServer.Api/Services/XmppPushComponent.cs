using System.Collections.Concurrent;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Xml;
using System.Xml.Linq;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Services;

public sealed class XmppPushComponent(
    IOptions<PushOptions> options, PushDispatcher dispatcher, ILogger<XmppPushComponent> log) : BackgroundService
{
    private const string PubSubNs = "http://jabber.org/protocol/pubsub";
    private const string DiscoInfoNs = "http://jabber.org/protocol/disco#info";
    private const string PushNs = "urn:xmpp:push:0";
    private const string StanzaErrorNs = "urn:ietf:params:xml:ns:xmpp-stanzas";
    private static readonly XNamespace Cn = "jabber:component:accept";

    private readonly ConcurrentDictionary<string, TaskCompletionSource<XElement>> _pending = new();
    private volatile Func<XElement, Task>? _send;

    public async Task<ComponentReply> RequestAsync(string to, XElement child, CancellationToken ct, string type = "set")
    {
        var send = _send ?? throw new EjabberdException("xmpp component is not connected");
        var id = Guid.NewGuid().ToString("N");
        var waiting = new TaskCompletionSource<XElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[id] = waiting;
        try
        {
            await send(new XElement(Cn + "iq",
                new XAttribute("type", type), new XAttribute("id", id),
                new XAttribute("from", options.Value.Component.Domain), new XAttribute("to", to), child));
            var reply = await waiting.Task.WaitAsync(TimeSpan.FromSeconds(15), ct);
            if ((string?)reply.Attribute("type") == "result") return new ComponentReply(true, null);
            var condition = reply.Elements().FirstOrDefault(e => e.Name.LocalName == "error")?.Elements()
                .FirstOrDefault(e => e.Name.NamespaceName == StanzaErrorNs && e.Name.LocalName != "text")?.Name.LocalName;
            return new ComponentReply(false, condition ?? "unknown");
        }
        catch (Exception ex) when (ex is TimeoutException or IOException)
        {
            throw new EjabberdException($"xmpp component request failed: {ex.Message}");
        }
        finally
        {
            _pending.TryRemove(id, out _);
        }
    }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        var o = options.Value.Component;
        if (!o.Enabled || string.IsNullOrWhiteSpace(o.Secret))
        {
            log.LogInformation("push component is disabled");
            return;
        }

        var delay = TimeSpan.FromSeconds(2);
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await RunSessionAsync(o, ct);
            }
            catch (Exception ex) when (ct.IsCancellationRequested || ex is OperationCanceledException)
            {
                return;
            }
            catch (Exception ex)
            {
                log.LogWarning("push component connection lost: {Message}", ex.Message);
            }

            try
            {
                await Task.Delay(delay, ct);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            delay = TimeSpan.FromSeconds(Math.Min(delay.TotalSeconds * 2, 30));
        }
    }

    private async Task RunSessionAsync(PushComponentOptions o, CancellationToken ct)
    {
        using var tcp = new TcpClient();
        await tcp.ConnectAsync(o.Host, o.Port, ct);
        using var closeOnCancel = ct.Register(() => tcp.Close());
        var stream = tcp.GetStream();
        var writeLock = new SemaphoreSlim(1, 1);

        async Task SendAsync(string xml)
        {
            await writeLock.WaitAsync(CancellationToken.None);
            try
            {
                var bytes = Encoding.UTF8.GetBytes(xml);
                await stream.WriteAsync(bytes);
                await stream.FlushAsync();
            }
            finally
            {
                writeLock.Release();
            }
        }

        Task SendElement(XElement e) => SendAsync(e.ToString(SaveOptions.DisableFormatting));

        var settings = new XmlReaderSettings
        {
            Async = true,
            ConformanceLevel = ConformanceLevel.Fragment,
            DtdProcessing = DtdProcessing.Prohibit,
            IgnoreWhitespace = true
        };
        using var reader = XmlReader.Create(stream, settings);

        await SendAsync($"<?xml version='1.0'?><stream:stream xmlns='{Cn.NamespaceName}' xmlns:stream='http://etherx.jabber.org/streams' to='{o.Domain}'>");
        await reader.MoveToContentAsync();
        if (reader.LocalName != "stream") throw new InvalidOperationException("unexpected stream header");
        var streamId = reader.GetAttribute("id") ?? throw new InvalidOperationException("stream id missing");

        var hash = Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(streamId + o.Secret))).ToLowerInvariant();
        await SendAsync($"<handshake>{hash}</handshake>");
        await reader.ReadAsync();

        using var pingCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        _ = Task.Run(async () =>
        {
            try
            {
                while (true)
                {
                    await Task.Delay(TimeSpan.FromSeconds(30), pingCts.Token);
                    await SendAsync(" ");
                }
            }
            catch
            {
            }
        }, CancellationToken.None);

        var authenticated = false;
        try
        {
            while (!reader.EOF)
            {
                if (reader.NodeType == XmlNodeType.Element && reader.Depth == 1)
                {
                    XElement el;
                    using (var sub = reader.ReadSubtree())
                        el = await XElement.LoadAsync(sub, LoadOptions.None, ct);

                    if (!authenticated)
                    {
                        if (el.Name.LocalName != "handshake")
                            throw new InvalidOperationException($"component handshake rejected ({el.Name.LocalName})");
                        authenticated = true;
                        _send = SendElement;
                        log.LogInformation("push component connected as {Domain}", o.Domain);
                    }
                    else
                    {
                        _ = Task.Run(() => HandleStanzaAsync(el, SendElement, ct), CancellationToken.None);
                    }

                    await reader.ReadAsync();
                    continue;
                }

                if (reader.NodeType == XmlNodeType.EndElement && reader.Depth == 0) break;
                await reader.ReadAsync();
            }
        }
        finally
        {
            _send = null;
            pingCts.Cancel();
        }

        throw new IOException("push component stream closed");
    }

    private async Task HandleStanzaAsync(XElement el, Func<XElement, Task> send, CancellationToken ct)
    {
        try
        {
            log.LogDebug("component stanza: {Xml}", el.ToString(SaveOptions.DisableFormatting));
            if (el.Name.LocalName != "iq") return;
            var type = (string?)el.Attribute("type");
            if (type is "result" or "error")
            {
                if (_pending.TryRemove((string?)el.Attribute("id") ?? "", out var waiting)) waiting.TrySetResult(el);
                return;
            }
            if (type is not ("get" or "set")) return;

            var pubsub = el.Elements().FirstOrDefault(e => e.Name.LocalName == "pubsub" && e.Name.NamespaceName == PubSubNs);
            var disco = el.Elements().FirstOrDefault(e => e.Name.LocalName == "query" && e.Name.NamespaceName == DiscoInfoNs);

            if (type == "set" && pubsub is not null)
            {
                var outcome = await HandlePublishAsync(pubsub, ct);
                await send(outcome switch
                {
                    PublishOutcome.Accepted => Reply(el, "result"),
                    PublishOutcome.Forbidden => ErrorReply(el, "forbidden", "auth"),
                    _ => ErrorReply(el, "item-not-found", "cancel")
                });
                return;
            }

            if (type == "get" && disco is not null)
            {
                var result = Reply(el, "result");
                result.Add(new XElement((XNamespace)DiscoInfoNs + "query",
                    new XElement((XNamespace)DiscoInfoNs + "identity",
                        new XAttribute("category", "pubsub"), new XAttribute("type", "push"), new XAttribute("name", "Chat Push")),
                    new XElement((XNamespace)DiscoInfoNs + "feature", new XAttribute("var", PushNs))));
                await send(result);
                return;
            }

            await send(ErrorReply(el, "feature-not-implemented", "cancel"));
        }
        catch (Exception ex)
        {
            log.LogError(ex, "push component stanza handling failed");
        }
    }

    private async Task<PublishOutcome> HandlePublishAsync(XElement pubsub, CancellationToken ct)
    {
        var publish = pubsub.Elements().FirstOrDefault(e => e.Name.LocalName == "publish");
        var node = (string?)publish?.Attribute("node");
        if (publish is null || string.IsNullOrEmpty(node)) return PublishOutcome.ItemNotFound;

        var secret = FieldValue(pubsub.Elements().FirstOrDefault(e => e.Name.LocalName == "publish-options"), "secret");
        var notification = publish.Descendants()
            .FirstOrDefault(e => e.Name.LocalName == "notification" && e.Name.NamespaceName == PushNs);
        var count = FieldValue(notification, "message-count");
        var sender = FieldValue(notification, "last-message-sender");

        return await dispatcher.HandleAsync(new PushNotification(node, secret, count, sender), ct);
    }

    private static string? FieldValue(XElement? scope, string name) =>
        scope?.Descendants()
            .Where(e => e.Name.LocalName == "field" && (string?)e.Attribute("var") == name)
            .Select(f => f.Elements().FirstOrDefault(v => v.Name.LocalName == "value")?.Value)
            .FirstOrDefault();

    private static XElement Reply(XElement request, string type) =>
        new(Cn + "iq",
            new XAttribute("type", type),
            new XAttribute("id", (string?)request.Attribute("id") ?? ""),
            new XAttribute("to", (string?)request.Attribute("from") ?? ""),
            new XAttribute("from", (string?)request.Attribute("to") ?? ""));

    private static XElement ErrorReply(XElement request, string condition, string errorType)
    {
        var reply = Reply(request, "error");
        reply.Add(new XElement(Cn + "error", new XAttribute("type", errorType),
            new XElement((XNamespace)StanzaErrorNs + condition)));
        return reply;
    }
}

public sealed record ComponentReply(bool Ok, string? Error);

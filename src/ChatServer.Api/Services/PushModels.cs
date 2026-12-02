namespace ChatServer.Api.Services;

public enum PushResult
{
    Sent,
    InvalidToken,
    Failed,
    NotConfigured
}

public sealed record PushMessage(string Token, string Title, string Body, IReadOnlyDictionary<string, string> Data);

public interface IPushSender
{
    Task<PushResult> SendAsync(PushMessage message, CancellationToken ct);
}

namespace ChatServer.Api.Services;

public enum CdnDeleteResult
{
    Deleted,
    Failed,
    NotConfigured
}

public interface ICdnClient
{
    Task<(CdnDeleteResult Result, string? Error)> DeleteAsync(string path, CancellationToken ct);
}

public sealed class NotConfiguredCdnClient : ICdnClient
{
    public Task<(CdnDeleteResult Result, string? Error)> DeleteAsync(string path, CancellationToken ct) =>
        Task.FromResult<(CdnDeleteResult, string?)>((CdnDeleteResult.NotConfigured, null));
}

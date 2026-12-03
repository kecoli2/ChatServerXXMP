using Azure;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Services;

public enum CdnDeleteResult
{
    Deleted,
    Failed,
    NotConfigured,
    DryRun
}

public interface ICdnClient
{
    Task<(CdnDeleteResult Result, string? Error)> DeleteAsync(string path, CancellationToken ct);
}

public sealed class BlobCdnClient(IOptions<CdnStorageOptions> options, ILogger<BlobCdnClient> log) : ICdnClient
{
    public async Task<(CdnDeleteResult Result, string? Error)> DeleteAsync(string path, CancellationToken ct)
    {
        var o = options.Value;
        var targets = o.Targets(path, ChatAttachmentPaths.IsImage(path));
        if (o.IsOff || string.IsNullOrWhiteSpace(o.ConnectionString) || targets.Count == 0)
            return (CdnDeleteResult.NotConfigured, null);

        try
        {
            var containers = new Dictionary<string, BlobContainerClient>();
            foreach (var name in targets.Select(t => t.Container).Distinct())
            {
                var container = new BlobContainerClient(o.ConnectionString, name);
                if (!await container.ExistsAsync(ct))
                    return Failure(path, $"container_not_found: {name}");
                containers[name] = container;
            }

            var found = 0;
            foreach (var (containerName, blobName) in targets)
            {
                var blob = containers[containerName].GetBlobClient(blobName);
                if (o.IsDryRun)
                {
                    bool exists = await blob.ExistsAsync(ct);
                    log.LogInformation("cdn dry run: {Container}/{Blob} {State}", containerName, blobName, exists ? "would be deleted" : "not found");
                    continue;
                }
                bool deleted = await blob.DeleteIfExistsAsync(DeleteSnapshotsOption.IncludeSnapshots, cancellationToken: ct);
                if (deleted) found++;
                log.LogInformation("cdn delete: {Container}/{Blob} {State}", containerName, blobName, deleted ? "deleted" : "not found");
            }
            if (o.IsDryRun) return (CdnDeleteResult.DryRun, null);
            return (CdnDeleteResult.Deleted, found == 0 ? "blob_not_found" : null);
        }
        catch (RequestFailedException ex)
        {
            return Failure(path, $"{ex.Status} {ex.ErrorCode}");
        }
        catch (Exception ex) when (ex is FormatException or ArgumentException or AggregateException)
        {
            return Failure(path, ex.GetType().Name);
        }
    }

    private (CdnDeleteResult, string) Failure(string path, string error)
    {
        log.LogWarning("cdn delete failed: {Path} {Error}", path, error);
        return (CdnDeleteResult.Failed, error);
    }
}

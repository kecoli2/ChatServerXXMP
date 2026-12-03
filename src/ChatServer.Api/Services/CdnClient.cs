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
        var image = ChatAttachmentPaths.IsImage(path);
        var containerName = image ? o.ImagesContainer : o.FilesContainer;
        if (o.IsOff || string.IsNullOrWhiteSpace(o.ConnectionString) || string.IsNullOrWhiteSpace(containerName))
            return (CdnDeleteResult.NotConfigured, null);

        try
        {
            var container = new BlobContainerClient(o.ConnectionString, containerName);
            if (!await container.ExistsAsync(ct))
                return (CdnDeleteResult.Failed, $"container_not_found: {containerName}");

            var found = 0;
            foreach (var name in o.BlobNames(path, image))
            {
                var blob = container.GetBlobClient(name);
                if (o.IsDryRun)
                {
                    bool exists = await blob.ExistsAsync(ct);
                    log.LogInformation("cdn dry run: {Container}/{Blob} {State}", containerName, name, exists ? "would be deleted" : "not found");
                    continue;
                }
                bool deleted = await blob.DeleteIfExistsAsync(DeleteSnapshotsOption.IncludeSnapshots, cancellationToken: ct);
                if (deleted) found++;
                log.LogInformation("cdn delete: {Container}/{Blob} {State}", containerName, name, deleted ? "deleted" : "not found");
            }
            if (o.IsDryRun) return (CdnDeleteResult.DryRun, null);
            return (CdnDeleteResult.Deleted, found == 0 ? "blob_not_found" : null);
        }
        catch (RequestFailedException ex)
        {
            return (CdnDeleteResult.Failed, $"{ex.Status} {ex.ErrorCode}");
        }
        catch (Exception ex) when (ex is FormatException or ArgumentException or AggregateException)
        {
            return (CdnDeleteResult.Failed, ex.GetType().Name);
        }
    }
}

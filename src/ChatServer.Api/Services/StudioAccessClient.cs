using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Services;

public enum StudioAccess
{
    Allowed,
    Unauthorized,
    Forbidden,
    Unavailable
}

public sealed class StudioAccessClient(HttpClient http, IOptions<LiveOptions> live, ILogger<StudioAccessClient> log)
{
    public async Task<StudioAccess> CheckTenantAsync(string bearer, int tenantId, CancellationToken ct)
    {
        var url = live.Value.StudioApiBaseUrl!.TrimEnd('/') + "/api/v1/Chat/Settings/Get";
        using var request = new HttpRequestMessage(HttpMethod.Post, url) { Content = JsonContent.Create(new { tenantId }) };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        try
        {
            using var response = await http.SendAsync(request, ct);
            if (response.StatusCode == HttpStatusCode.Unauthorized) return StudioAccess.Unauthorized;
            if (response.StatusCode == HttpStatusCode.Forbidden) return StudioAccess.Forbidden;
            if (!response.IsSuccessStatusCode)
            {
                log.LogWarning("studio access check returned {Status}", (int)response.StatusCode);
                return StudioAccess.Unavailable;
            }
            using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
            return TenantOf(body.RootElement) == tenantId ? StudioAccess.Allowed : StudioAccess.Unavailable;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            log.LogWarning(ex, "studio access check failed");
            return StudioAccess.Unavailable;
        }
    }

    private static int? TenantOf(JsonElement body)
    {
        if (body.ValueKind != JsonValueKind.Object) return null;
        foreach (var p in body.EnumerateObject())
            if (p.Name.Equals("tenantId", StringComparison.OrdinalIgnoreCase) && p.Value.TryGetInt32(out var id))
                return id;
        return null;
    }
}

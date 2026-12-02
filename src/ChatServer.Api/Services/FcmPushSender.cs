using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace ChatServer.Api.Services;

public sealed class FcmPushSender(
    IHttpClientFactory httpFactory, IOptions<PushOptions> options, ILogger<FcmPushSender> log) : IPushSender
{
    private sealed record ServiceAccount(string ClientEmail, string PrivateKey, string TokenUri, string? ProjectId);

    private readonly SemaphoreSlim _tokenLock = new(1, 1);
    private ServiceAccount? _account;
    private string? _accessToken;
    private DateTime _accessTokenExpires;

    public async Task<PushResult> SendAsync(PushMessage message, CancellationToken ct)
    {
        ServiceAccount? account;
        try
        {
            account = LoadAccount();
        }
        catch (Exception ex)
        {
            log.LogError(ex, "FCM service account is invalid");
            return PushResult.NotConfigured;
        }

        var fcm = options.Value.Fcm;
        var project = fcm.ProjectId ?? account?.ProjectId;
        if (account is null || string.IsNullOrWhiteSpace(project)) return PushResult.NotConfigured;

        try
        {
            var accessToken = await GetAccessTokenAsync(account, ct);
            using var http = httpFactory.CreateClient();
            http.Timeout = TimeSpan.FromSeconds(10);
            using var request = new HttpRequestMessage(
                HttpMethod.Post, $"{fcm.ApiBaseUrl.TrimEnd('/')}/v1/projects/{project}/messages:send");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);

            var body = new
            {
                message = new
                {
                    token = message.Token,
                    notification = new { title = message.Title, body = message.Body },
                    data = message.Data,
                    android = new { priority = "HIGH" },
                    apns = new { headers = new Dictionary<string, string> { ["apns-priority"] = "10" } }
                }
            };
            request.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");

            using var response = await http.SendAsync(request, ct);
            if (response.IsSuccessStatusCode) return PushResult.Sent;

            var text = await response.Content.ReadAsStringAsync(ct);
            if (response.StatusCode == HttpStatusCode.NotFound || text.Contains("UNREGISTERED", StringComparison.Ordinal))
                return PushResult.InvalidToken;
            if (response.StatusCode == HttpStatusCode.Unauthorized) _accessToken = null;

            log.LogWarning("FCM send failed: {Status} {Body}", (int)response.StatusCode, text.Length > 300 ? text[..300] : text);
            return PushResult.Failed;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            log.LogWarning(ex, "FCM send failed");
            return PushResult.Failed;
        }
    }

    public async Task<FcmCheckResult> CheckAsync(CancellationToken ct)
    {
        ServiceAccount? account;
        try
        {
            account = LoadAccount();
        }
        catch (Exception ex)
        {
            return new FcmCheckResult(false, null, false, null, $"service account unreadable: {ex.Message}");
        }

        var fcm = options.Value.Fcm;
        var project = fcm.ProjectId ?? account?.ProjectId;
        if (account is null || string.IsNullOrWhiteSpace(project))
            return new FcmCheckResult(false, project, false, null, "FCM is not configured");

        string accessToken;
        try
        {
            accessToken = await GetAccessTokenAsync(account, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return new FcmCheckResult(true, project, false, null, $"token exchange failed: {ex.Message}");
        }

        try
        {
            using var http = httpFactory.CreateClient();
            http.Timeout = TimeSpan.FromSeconds(10);
            using var request = new HttpRequestMessage(
                HttpMethod.Post, $"{fcm.ApiBaseUrl.TrimEnd('/')}/v1/projects/{project}/messages:send");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
            var body = new
            {
                validate_only = true,
                message = new { token = "validation-only-token", notification = new { title = "check", body = "check" } }
            };
            request.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");

            using var response = await http.SendAsync(request, ct);
            var status = (int)response.StatusCode;
            var text = await response.Content.ReadAsStringAsync(ct);
            var detail = status switch
            {
                200 => "accepted",
                400 when text.Contains("INVALID_ARGUMENT", StringComparison.Ordinal) =>
                    "credentials and project are valid (dummy token rejected as expected)",
                401 => "unauthorized: access token was rejected",
                403 => "permission denied: enable the Firebase Cloud Messaging API (v1) and check the service account role",
                404 => "project or endpoint not found",
                _ => text.Length > 200 ? text[..200] : text
            };
            return new FcmCheckResult(true, project, true, status, detail);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return new FcmCheckResult(true, project, true, null, $"FCM request failed: {ex.Message}");
        }
    }

    private ServiceAccount? LoadAccount()
    {
        if (_account is not null) return _account;

        var fcm = options.Value.Fcm;
        string? json = null;
        if (!string.IsNullOrWhiteSpace(fcm.ServiceAccountJson))
            json = fcm.ServiceAccountJson;
        else if (!string.IsNullOrWhiteSpace(fcm.ServiceAccountJsonPath) && File.Exists(fcm.ServiceAccountJsonPath))
            json = File.ReadAllText(fcm.ServiceAccountJsonPath);
        if (json is null) return null;

        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        _account = new ServiceAccount(
            root.GetProperty("client_email").GetString()!,
            root.GetProperty("private_key").GetString()!,
            root.TryGetProperty("token_uri", out var tokenUri) ? tokenUri.GetString()! : "https://oauth2.googleapis.com/token",
            root.TryGetProperty("project_id", out var projectId) ? projectId.GetString() : null);
        return _account;
    }

    private async Task<string> GetAccessTokenAsync(ServiceAccount account, CancellationToken ct)
    {
        if (_accessToken is not null && DateTime.UtcNow < _accessTokenExpires) return _accessToken;

        await _tokenLock.WaitAsync(ct);
        try
        {
            if (_accessToken is not null && DateTime.UtcNow < _accessTokenExpires) return _accessToken;

            using var rsa = RSA.Create();
            rsa.ImportFromPem(account.PrivateKey);
            var now = DateTime.UtcNow;
            var descriptor = new SecurityTokenDescriptor
            {
                Issuer = account.ClientEmail,
                Audience = account.TokenUri,
                IssuedAt = now,
                Expires = now.AddMinutes(55),
                Claims = new Dictionary<string, object> { ["scope"] = "https://www.googleapis.com/auth/firebase.messaging" },
                SigningCredentials = new SigningCredentials(new RsaSecurityKey(rsa), SecurityAlgorithms.RsaSha256)
                {
                    CryptoProviderFactory = new CryptoProviderFactory { CacheSignatureProviders = false }
                }
            };
            var assertion = new JsonWebTokenHandler().CreateToken(descriptor);

            using var http = httpFactory.CreateClient();
            http.Timeout = TimeSpan.FromSeconds(10);
            using var response = await http.PostAsync(account.TokenUri, new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "urn:ietf:params:oauth:grant-type:jwt-bearer",
                ["assertion"] = assertion
            }), ct);
            response.EnsureSuccessStatusCode();

            using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
            _accessToken = doc.RootElement.GetProperty("access_token").GetString()!;
            var expiresIn = doc.RootElement.TryGetProperty("expires_in", out var e) ? e.GetInt32() : 3600;
            _accessTokenExpires = DateTime.UtcNow.AddSeconds(Math.Max(60, expiresIn - 60));
            return _accessToken;
        }
        finally
        {
            _tokenLock.Release();
        }
    }
}

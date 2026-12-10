using System.Security.Claims;
using System.Text;
using System.Threading.RateLimiting;
using ChatServer.Api;
using ChatServer.Api.Data;
using ChatServer.Api.Endpoints;
using ChatServer.Api.Services;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Npgsql;

var builder = WebApplication.CreateBuilder(args);

var problems = StartupValidation.Check(builder.Configuration, builder.Environment);
if (problems.Count > 0)
    throw new InvalidOperationException("Invalid production configuration:\n - " + string.Join("\n - ", problems));

if (builder.Environment.IsProduction())
{
    builder.Logging.ClearProviders();
    builder.Logging.AddJsonConsole();
}

builder.WebHost.ConfigureKestrel(o =>
{
    o.AddServerHeader = false;
    o.Limits.MaxRequestBodySize = 64 * 1024;
});

builder.Services.Configure<ChatOptions>(builder.Configuration.GetSection("Chat"));
builder.Services.Configure<EjabberdOptions>(builder.Configuration.GetSection("Ejabberd"));
builder.Services.Configure<RepzoneAuthOptions>(builder.Configuration.GetSection("RepzoneAuth"));
builder.Services.Configure<AdminOptions>(builder.Configuration.GetSection("Admin"));
builder.Services.Configure<RepzoneApiOptions>(builder.Configuration.GetSection("RepzoneApi"));
builder.Services.AddMemoryCache();
builder.Services.AddHttpClient<RepzoneDirectoryClient>(c => c.Timeout = TimeSpan.FromSeconds(10));
builder.Services.AddScoped<DirectorySyncService>();
builder.Services.AddScoped<RosterSyncService>();

builder.Services.AddDbContext<ChatDbContext>(o =>
    o.UseSqlServer(builder.Configuration.GetConnectionString("ChatApi"),
        sql => sql.MigrationsHistoryTable("__EFMigrationsHistory", ChatDbContext.SchemaName)));

builder.Services.AddHttpClient<EjabberdClient>((sp, c) =>
{
    var o = sp.GetRequiredService<IOptions<EjabberdOptions>>().Value;
    c.BaseAddress = new Uri(o.ApiBaseUrl.TrimEnd('/') + "/");
    c.Timeout = TimeSpan.FromSeconds(15);
});
builder.Services.AddSingleton<XmppTokenService>();
builder.Services.AddScoped<CallerResolver>();
builder.Services.Configure<RetentionOptions>(builder.Configuration.GetSection("Retention"));
builder.Services.Configure<CdnStorageOptions>(builder.Configuration.GetSection("CdnStorage"));
builder.Services.AddSingleton<ICdnClient, BlobCdnClient>();
builder.Services.AddScoped<AttachmentCleaner>();
builder.Services.AddScoped<RetentionRunner>();
builder.Services.AddHostedService<RetentionBackgroundService>();
builder.Services.Configure<PushOptions>(builder.Configuration.GetSection("Push"));
builder.Services.AddHttpClient();
builder.Services.AddSingleton<FcmPushSender>();
builder.Services.AddSingleton<IPushSender>(sp => sp.GetRequiredService<FcmPushSender>());
builder.Services.AddSingleton<PushDispatcher>();
builder.Services.AddSingleton<XmppPushComponent>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<XmppPushComponent>());
builder.Services.Configure<LiveOptions>(builder.Configuration.GetSection("Live"));
builder.Services.AddScoped<LiveChannelService>();
builder.Services.AddHttpClient<StudioAccessClient>(c => c.Timeout = TimeSpan.FromSeconds(10));

var auth = builder.Configuration.GetSection("RepzoneAuth").Get<RepzoneAuthOptions>() ?? new RepzoneAuthOptions();
if (string.IsNullOrWhiteSpace(auth.Authority) && string.IsNullOrWhiteSpace(auth.SigningKey))
    throw new InvalidOperationException("RepzoneAuth requires either Authority or SigningKey");

builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer(o =>
{
    o.MapInboundClaims = false;
    if (!string.IsNullOrWhiteSpace(auth.Authority)) o.Authority = auth.Authority;
    o.TokenValidationParameters = new TokenValidationParameters
    {
        ValidateIssuer = auth.IssuerList.Length > 0 || !string.IsNullOrWhiteSpace(auth.Authority),
        ValidIssuers = auth.IssuerList,
        ValidateAudience = auth.AudienceList.Length > 0,
        ValidAudiences = auth.AudienceList,
        ValidateLifetime = true,
        ClockSkew = TimeSpan.FromMinutes(1),
        ValidateIssuerSigningKey = true,
        IssuerSigningKey = string.IsNullOrWhiteSpace(auth.SigningKey)
            ? null
            : new SymmetricSecurityKey(Encoding.UTF8.GetBytes(auth.SigningKey))
    };
});
builder.Services.AddAuthorization();

var limits = builder.Configuration.GetSection("RateLimit").Get<RateLimitOptions>() ?? new RateLimitOptions();
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;

    string UserKey(HttpContext c) => c.User.Identity?.IsAuthenticated == true
        ? $"u:{c.User.FindFirstValue(auth.TenantIdClaim)}:{c.User.FindFirstValue(auth.UserIdClaim)}"
        : $"ip:{c.Connection.RemoteIpAddress}";

    FixedWindowRateLimiterOptions Window(int permit) => new()
    {
        PermitLimit = permit,
        Window = TimeSpan.FromMinutes(1),
        QueueLimit = 0,
        AutoReplenishment = true
    };

    o.AddPolicy("chat", c => RateLimitPartition.GetFixedWindowLimiter(UserKey(c), _ => Window(limits.ChatPerMinute)));
    o.AddPolicy("session", c => RateLimitPartition.GetFixedWindowLimiter(UserKey(c), _ => Window(limits.SessionPerMinute)));
    o.AddPolicy("admin", c => RateLimitPartition.GetFixedWindowLimiter($"ip:{c.Connection.RemoteIpAddress}", _ => Window(limits.AdminPerMinute)));
});

if (builder.Configuration.GetValue<bool>("Proxy:UseForwardedHeaders"))
{
    builder.Services.Configure<ForwardedHeadersOptions>(o =>
    {
        o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
        o.KnownIPNetworks.Clear();
        o.KnownProxies.Clear();
    });
}

builder.Services.AddProblemDetails();

var app = builder.Build();

if (builder.Configuration.GetValue<bool>("Proxy:UseForwardedHeaders"))
    app.UseForwardedHeaders();

app.UseExceptionHandler();

if (builder.Configuration.GetValue<bool>("Database:AutoMigrate"))
{
    using var scope = app.Services.CreateScope();
    scope.ServiceProvider.GetRequiredService<ChatDbContext>().Database.Migrate();
}

app.Use(async (ctx, next) =>
{
    try
    {
        await next();
    }
    catch (EjabberdException ex)
    {
        app.Logger.LogError(ex, "chat server error");
        if (!ctx.Response.HasStarted)
        {
            ctx.Response.StatusCode = StatusCodes.Status502BadGateway;
            await ctx.Response.WriteAsJsonAsync(new { error = "chat_server_unavailable" });
        }
    }
});

var devEnabled = builder.Configuration.GetValue<bool>("Dev:Enabled");
if (devEnabled)
{
    app.UseDefaultFiles();
    app.UseStaticFiles(new StaticFileOptions { OnPrepareResponse = c => c.Context.Response.Headers.CacheControl = "no-cache" });
}

app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();

app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.MapGet("/health/live", () => Results.Ok(new { status = "ok" }));
app.MapGet("/health/ready", async (ChatDbContext db, EjabberdClient ejabberd, IConfiguration cfg, CancellationToken ct) =>
{
    var checks = new Dictionary<string, string>();

    async Task Check(string name, Func<Task<bool>> probe)
    {
        try
        {
            checks[name] = await probe() ? "ok" : "fail";
        }
        catch
        {
            checks[name] = "fail";
        }
    }

    await Check("chatApiDb", () => db.Database.CanConnectAsync(ct));
    await Check("ejabberd", () => ejabberd.StatusAsync(ct));
    await Check("chatDb", async () =>
    {
        await using var conn = new NpgsqlConnection(cfg.GetConnectionString("ChatDb"));
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand("SELECT 1", conn);
        await cmd.ExecuteScalarAsync(ct);
        return true;
    });

    var ok = checks.Values.All(v => v == "ok");
    return Results.Json(new { status = ok ? "ok" : "degraded", checks }, statusCode: ok ? 200 : 503);
});

ChatEndpoints.Map(app);
LiveEndpoints.Map(app);
GroupEndpoints.Map(app);
ConversationEndpoints.Map(app);
SupportUserEndpoints.Map(app);
DeviceEndpoints.Map(app);
AdminEndpoints.Map(app);
if (devEnabled) DevEndpoints.Map(app);

app.Run();

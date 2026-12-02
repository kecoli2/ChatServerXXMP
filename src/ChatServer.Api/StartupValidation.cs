namespace ChatServer.Api;

public static class StartupValidation
{
    public static List<string> Check(IConfiguration c, IHostEnvironment env)
    {
        var errors = new List<string>();
        if (!env.IsProduction()) return errors;

        void Need(string key, int min = 1)
        {
            var v = c[key];
            if (string.IsNullOrWhiteSpace(v)) errors.Add($"{key} is required");
            else if (v.Length < min) errors.Add($"{key} must be at least {min} characters");
        }

        void NotLocal(string key)
        {
            var v = c[key];
            if (string.IsNullOrWhiteSpace(v) || v.EndsWith("localhost", StringComparison.OrdinalIgnoreCase))
                errors.Add($"{key} must be a real domain, not localhost");
        }

        Need("ConnectionStrings:ChatApi");
        Need("ConnectionStrings:ChatDb");
        Need("Ejabberd:JwtSecret", 32);

        if (string.IsNullOrWhiteSpace(c["RepzoneAuth:Authority"])) Need("RepzoneAuth:SigningKey", 32);
        Need("RepzoneAuth:Issuer");

        if (c.GetValue<bool>("RepzoneApi:AutoProvision")) Need("RepzoneApi:BaseUrl");

        var admin = c["Admin:ApiKey"];
        if (!string.IsNullOrEmpty(admin) && admin.Length < 24) errors.Add("Admin:ApiKey must be at least 24 characters");

        NotLocal("Chat:XmppDomain");
        NotLocal("Chat:MucDomain");
        if (c.GetValue("Push:Component:Enabled", true))
        {
            Need("Push:Component:Secret", 16);
            NotLocal("Push:Component:Domain");
        }

        var ws = c["Chat:WebSocketUrl"];
        if (string.IsNullOrWhiteSpace(ws) || !ws.StartsWith("wss://", StringComparison.OrdinalIgnoreCase))
            errors.Add("Chat:WebSocketUrl must be a wss:// URL");

        if (c.GetValue<bool>("Database:AutoMigrate"))
            errors.Add("Database:AutoMigrate must be false in Production");

        if (c.GetValue<bool>("Dev:Enabled"))
            errors.Add("Dev:Enabled must be false in Production");

        return errors;
    }
}

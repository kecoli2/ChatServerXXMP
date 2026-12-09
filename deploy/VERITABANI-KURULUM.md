# Veritabanı kurulumu (bir kez)

Bu belgede şifre yok. `<...>` ile gösterilen yerleri kendin doldur; seçtiğin şifreleri yalnız App Service ayarlarına ve VM `.env` dosyasına gir.

Başlamadan önce: iki sunucunun da güvenlik duvarına (Networking) **kendi bilgisayarının IP'sini** ekle (portalda "Add current client IP address"). Kurulum bitince bu kuralı silebilirsin.

---

## A. PostgreSQL — `jabberchatdb` (ejabberd verisi)

Araç: pgAdmin (Query Tool) ya da psql. Sunucu: `<pg-sunucu>.postgres.database.azure.com`, port `5432`, SSL zorunlu.

### A1. Uygulama kullanıcısını aç — **yönetici** hesabıyla, `chatdb` veritabanına bağlıyken

```sql
CREATE ROLE chat_app WITH LOGIN PASSWORD '<chat_app için yeni güçlü şifre>';

GRANT CONNECT, TEMPORARY ON DATABASE chatdb TO chat_app;
GRANT USAGE, CREATE ON SCHEMA public TO chat_app;
```

Kontrol (yönetici hesabıyla):

```sql
SELECT has_schema_privilege('chat_app', 'public', 'CREATE');   -- true olmalı
SHOW password_encryption;                                        -- scram-sha-256 olmalı
```

### A2. ejabberd tablolarını kur — **`chat_app` kullanıcısıyla**, `chatdb` veritabanına bağlıyken

Depodaki `ejabberd/sql/pg.new.sql` dosyasının tamamını çalıştır (pgAdmin: Query Tool → dosyayı aç → F5; psql: aşağıdaki komut).

```
psql "host=<pg-sunucu>.postgres.database.azure.com port=5432 dbname=chatdb user=chat_app sslmode=require" -f ejabberd/sql/pg.new.sql
```

Tabloların sahibi `chat_app` olmalı; bu yüzden yönetici hesabıyla **çalıştırma**. (ejabberd ve API'nin gece temizlik işi bu tablolarda silme yapar.)

Kontrol (`chat_app` ile):

```sql
SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner = 'chat_app';   -- 42
```

---

## B. Azure SQL — Chat API veritabanı (`RepzoneChatDb`)

Araç: **SSMS** ya da **Azure Data Studio**. (Portaldaki Query editor betikteki `GO` satırlarını desteklemez.)

### B1. Şemayı kur — **yönetici** hesabıyla, `RepzoneChatDb` veritabanına bağlıyken

Depodaki `deploy/chatapi-schema.sql` dosyasının tamamını çalıştır. Betik tekrar çalıştırılmaya dayanıklıdır; yarıda kesilirse yeniden çalıştırmak güvenlidir. `chat` şemasını ve tabloları oluşturur.

Kontrol:

```sql
SELECT MigrationId FROM chat.__EFMigrationsHistory ORDER BY MigrationId;
-- 8 satır, sonuncusu 20261205162503_AttachmentPathIndex
```

### B2. API için ayrı kullanıcı (önerilir) — yine `RepzoneChatDb` veritabanına bağlıyken

API çalışırken tablo oluşturmaz, yalnız okur/yazar. Yönetici hesabını API'ye vermemek için:

```sql
CREATE USER chat_api WITH PASSWORD = '<chat_api için yeni güçlü şifre>';
ALTER ROLE db_datareader ADD MEMBER chat_api;
ALTER ROLE db_datawriter ADD MEMBER chat_api;
```

App Service'teki `ConnectionStrings__ChatApi` bu kullanıcıyla kurulur:

```
Server=tcp:<sql-sunucu>.database.windows.net,1433;Database=RepzoneChatDb;User ID=chat_api;Password=<chat_api şifresi>;Encrypt=True;TrustServerCertificate=False;Connection Timeout=30;
```

İleride yeni migration geldiğinde `chatapi-schema.sql` yeniden üretilir ve yönetici hesabıyla çalıştırılır; `chat_api` buna dokunmaz.

---

## Bitince bana yalnız şunları yaz (şifre değil)

- A1 ve A2 kontrol sorgularının sonucu (`true`, `scram-sha-256`, `42`)
- B1 kontrolünde kaç satır çıktığı
- PostgreSQL sunucusunun tam adı (`….postgres.database.azure.com`)
- B2'yi yapıp yapmadığın

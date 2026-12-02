# ChatServer

Repzone için gerçek zamanlı sohbet altyapısı. SignalR yerine standart bir XMPP sunucusu (ejabberd) kullanır; kimlik, kişi/grup kuralları ve bildirimler küçük bir .NET API üzerinden yönetilir.

```
Mobil ──WebSocket (XMPP)──► ejabberd ──► PostgreSQL 17   (mesaj arşivi, offline, odalar)
   │                           ▲  ▲
   └──── HTTPS ───► Chat API ──┘  └── push bileşeni (XEP-0357) ──► FCM
                       │
                       └──► SQL Server  (şema: chat — tenant, kullanıcı, kişi kuralı, grup, ek, cihaz)
```

- **ejabberd**: 1:1 mesaj, MUC (grup), MAM (geçmiş), offline kuyruk, push (`mod_push`).
- **Chat API** (.NET 10): Repzone JWT doğrular, ejabberd için kısa ömürlü JWT üretir, "kimle yazabilirim" listesini ve grupları yönetir, retention işini çalıştırır, push bileşeni olarak ejabberd'e bağlanır.
- **PostgreSQL**: yalnızca ejabberd'in verisi. **SQL Server**: yalnızca Chat API tabloları (`chat` şeması). Mesaj içeriği SQL Server'a yazılmaz.

## Hızlı başlangıç

1. `.env.example` dosyasını `.env` olarak kopyalayıp değerleri doldur.
2. `ejabberd/conf/jwt.key` dosyasını oluştur: `{"kty":"oct","alg":"HS256","k":"<JWT_HS256_SECRET>"}`
3. SQL Server'da `ChatApi` veritabanını ve `chat_app` kullanıcısını oluştur (şemayı API ilk açılışta kurar; geliştirmede `Database__AutoMigrate=true`).
4. `docker compose up -d`

| Servis | Adres |
|---|---|
| Chat API | `http://127.0.0.1:5290` |
| XMPP WebSocket | `ws://localhost:5280/ws` |
| ejabberd REST (yalnızca yerel) | `http://127.0.0.1:5281/api` |
| PostgreSQL (yalnızca yerel) | `127.0.0.1:5433` |

## Chat API

Kullanıcı uçları Repzone JWT ister (`TenantId` ve `UserId` claim'leri; adlar `RepzoneAuth` ayarından değiştirilebilir).

| Uç nokta | Görev |
|---|---|
| `POST /chat/session` | ejabberd hesabını hazırlar, WebSocket için JWT verir |
| `GET /chat/contacts` | Yazabileceği kişiler |
| `/chat/groups` | Grup oluştur, listele, üye ekle/çıkar, ayrıl, sil |
| `POST /chat/attachments` | CDN yolunu kaydeder (retention silme için) |
| `/chat/devices` | Push cihaz kaydı (FCM token → XEP-0357 node/secret) |

`/admin/*` uçları `X-Admin-Key` ister: tenant (`retentionDays`), kullanıcı, kişi kuralları ve `POST /admin/retention/run` (varsayılan **dry-run**).

## Retention

Günlük (`Retention:RunAtUtc`) ve elle çalışır. Tenant'ın `RetentionDays` değerinden eski 1:1 mesajları, grup mesajlarını ve offline kuyruğu siler; süresi dolan ekleri işaretler. CDN silme `ICdnClient` arkasındadır ve henüz yapılandırılmadı (ekler `ExpiredAt` ile işaretlenir, silinmez).

## Push bildirimi

ejabberd `mod_push` (XEP-0357) bildirim gerektiğinde `push.localhost` bileşenine yayın yapar; API bu bileşen olarak bağlanır, cihazı `node` ile bulur, FCM HTTP v1 ile iletir. İçerik sızdırılmaz (sabit gövde, başlıkta gönderen adı). FCM için `Push:Fcm:ServiceAccountJsonPath` (veya `...ServiceAccountJson`) gerekir; proje kimliği JSON'dan okunur. Yoksa bildirimler loglanıp atlanır.

Yerelde servis hesabı dosyası repoya girmeyen bir `docker-compose.override.yml` ile konteynere salt-okunur bağlanır (compose bunu otomatik yükler):

```yaml
services:
  api:
    environment:
      Push__Fcm__ServiceAccountJsonPath: /run/secrets/fcm-service-account.json
    volumes:
      - "<yerel-yol>/firebase-service-account.json:/run/secrets/fcm-service-account.json:ro"
```

Yapılandırmayı doğrulamak için `POST /admin/push/check` (`X-Admin-Key`): OAuth belirteci alır ve `validate_only` ile sahte bir token'a FCM isteği yapar. Gerçek bildirim göndermez; `authOk: true` ve `apiStatus: 400` kimlik bilgileri ile projenin geçerli olduğunu gösterir.

### Grup push (MUC/Sub, XEP-0369)

API, grup oluştururken ve üye eklerken her üyeyi odaya **abone** eder (`urn:xmpp:mucsub:nodes:messages`, takma ad = kullanıcının JID yerel kısmı); üye çıkarılınca aboneliği kaldırır. Mevcut gruplar için `POST /admin/groups/sync-subscriptions` (isteğe bağlı `tenantId`) abonelikleri ve `allow_subscription` seçeneğini tamamlar.

İstemciyi ilgilendiren davranış:

- Kullanıcı odaya **katılmışsa** mesaj normal `groupchat` olarak **bir kez** gelir (çift teslim yok).
- Katılmamışsa mesaj kullanıcının bare JID'ine `pubsub#event` zarfı içinde gelir; istemci iç mesajı açmalı ve `stanza-id` ile tekrarı ayıklamalı. Çevrimdışıysa aynı zarf offline kuyruğa düşer ve push tetiklenir.
- Zarflı mesaj kullanıcının kendi MAM arşivine de yazılır; grup geçmişi için oda MAM'i sorgulanmalıdır.
- Grup push'unda başlık grup adıdır, gövde sabittir. ejabberd bildirimde yalnızca oda JID'ini iletir, **gönderen adı gösterilemez**.

## Üretim

`deploy/` altında üretim kurulum paketi vardır (sertleştirilmiş ejabberd yapılandırması, nginx, compose, şema betiği, kılavuz): [deploy/README.md](deploy/README.md).

## Test

`poc/` altındaki betikler çalışan yığına karşı uçtan uca testtir (`cd poc && npm install`):

| Betik | Kapsam |
|---|---|
| `e2e.mjs` | JWT girişi, offline, MAM, MUC |
| `api-e2e.mjs` | API uçları ve yetkilendirme |
| `retention-test.mjs` | Retention (sentetik eski veri) |
| `push-test.mjs` | Push (sahte FCM; API'yi geçici olarak yeniden başlatır) |
| `limits.mjs`, `cap-test.mjs` | Mesaj boyutu, oda kapasitesi |
| `mucsub-probe.mjs` | MUC/Sub teslim davranışı (katılmadan, çift teslim, offline) |

## Bilinen sınırlar ve notlar

- Compose ayarları geliştirme içindir (`ASPNETCORE_ENVIRONMENT=Development`, otomatik migration, sırlar `.env`'den). Üretimde sırlar Key Vault vb. yerden verilmeli, otomatik migration kapatılmalı, `ejabberd.yml` içindeki `push.localhost` gerçek alan adına çevrilmeli.
- Repzone JWT şu an simetrik anahtarla (HS256) doğrulanır; ileride JWKS'e geçmek daha güvenli.
- Grup üye sınırı API'de `Chat:MaxGroupMembers` ile zorlanır.
- `legacy-mssql/`: ejabberd'i SQL Server üzerinde çalıştırma denemesinin arşivi. Erlang ODBC büyük kolonları okuyamadığı için bırakıldı.

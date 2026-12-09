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
| `GET /chat/settings` | Tenant'ın sohbet kuralları (oturum yanıtında da `settings` olarak gelir) |

### Yönetim (Studio)

Studio, Studio API üzerinden şu `/admin` uçlarını çağırır (`X-Admin-Key`; tenant yetkisini Studio API denetler):

| Uç nokta | Görev |
|---|---|
| `GET /admin/tenants?ids=1,2` | Tenant'lar: ayarlar + kullanıcı / çevrimiçi / engelli sayıları |
| `GET` / `PUT /admin/tenants/{id}/settings` | Sohbet açık/kapalı, saklama süresi, grup açma ve üye sınırı, ek izni ve boyut sınırı. Kayıt yoksa varsayılanlar döner; PUT tam değiştirmedir. Sohbet kapatılınca açık oturumlar hemen düşer |
| `GET /admin/tenants/{id}/sessions` | Şu an bağlı kullanıcılar (ejabberd `connected_users_info`): oturumlar, bağlantı türü, IP, durum, bağlanma zamanı, push platformları |
| `GET /admin/tenants/{id}/users` | Sohbete girmiş tüm kullanıcılar: çevrimiçi ve engel bilgisi |
| `POST /admin/tenants/{id}/users/{userId}/kick` | Oturumları düşürür (istemci yeniden bağlanır) |
| `POST /admin/tenants/{id}/users/{userId}/block` `{ reason }` / `.../unblock` | Engeller: ejabberd `ban_account` (oturumları düşürür, JWT ile girişi de reddeder) + Chat API oturum vermez. **ejabberd'de `mod_private` açık olmalı**, yoksa `502 ban_failed` |

**Destek hattı.** Studio operatörleri kullanıcılara tenant'ın ortak destek hesabıyla yazar: `UserId 0` (`t{tenant}u0`). Ayarlarda
`supportEnabled` / `supportName` (null = değiştirme). Kullanıcı destek hesabını ancak konuşma açılınca (iki yönlü `support` kişi kuralı) görür.
Repzone JWT'si `UserId <= 0` taşıyamaz; destek hesabı kullanıcı listelerinde ve sayımlarda yoktur, bağlantı kesme ve engelleme uygulanmaz.

| Uç nokta | Görev |
|---|---|
| `POST /admin/tenants/{id}/support/session` | Destek hesabı için XMPP token'ı (hesap yoksa açılır). Hat kapalıysa `403 support_disabled` |
| `GET /admin/tenants/{id}/support/conversations` | Açık konuşmalar (kullanıcı, çevrimiçi) |
| `POST` / `DELETE /admin/tenants/{id}/support/conversations/{userId}` | Konuşma aç (kullanıcının kişi listesine destek eklenir) / kapat. Pasif ya da engelli kullanıcı `409 user_not_available` |

Studio tarayıcıdan doğrudan WebSocket'e bağlanır, carbons açar; gönderdiği mesaja `<operator xmlns="urn:repzone:chat:support" id="…" name="…"/>` ekler.
Hat kapatılınca destek hesabı pasifleşir ve açık bağlantıları kesilir; arşiv silinmez.

Test: `poc/tenant-admin-test.mjs` (sentetik tenant, her modda), `poc/support-line-test.mjs` (destek hattı), `poc/admin-sessions-probe.mjs` (ejabberd komutları).

`/admin/*` uçları `X-Admin-Key` ister: tenant (`retentionDays`), kullanıcı, kişi kuralları ve `POST /admin/retention/run` (varsayılan **dry-run**).

## Retention

Günlük (`Retention:RunAtUtc`) ve elle çalışır. Tenant'ın `RetentionDays` değerinden eski 1:1 mesajları, grup mesajlarını ve offline kuyruğu siler; süresi dolan ekleri işaretleyip depodan siler. Birebir konuşmayı iki taraf da silince de ekler silinir.

Depodan silme varsayılan olarak **kapalıdır** (ekler yalnız işaretlenir). Açmak için `.env` içinde: `CDN_STORAGE_CONNECTION` (depolama bağlantı dizesi; repoya yazılmaz), `CDN_FILES_CONTAINER`, `CDN_IMAGES_CONTAINER` ve `CDN_STORAGE_MODE`. Resimde (video küçük resmi dahil) iki yerden silinir: yüklenen orijinal `CDN_IMAGES_RAW_CONTAINER` içinde `{path}` (varsayılan `image-raw`) ve küçültülmüş kopyalar `CDN_IMAGES_CONTAINER` içinde `CDN_IMAGE_BLOB_NAMES` adlarıyla (varsayılan `xs/{path},s/{path},m/{path},l/{path},xl/{path}`). Önce `dryrun` ile çalıştırın: API günlüğünde "would be deleted / not found" satırları konteyner ve blob adlarını doğrular, yanlış konteyner adı "cdn delete failed: ... container_not_found" uyarısı verir; sonra `delete`. Yalnız `{tenant}/OperationalData/Chat/` altındaki yollar silinir. CDN önbelleği temizlenmez.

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

**İstemci odaya hiç katılmamalıdır (JOIN yok), sadece abonelik kullanılır.** Ölçüldü: katılan bir istemcinin bağlantısı sert kopunca (uygulama öldürülürse) oda onu 300 saniye "katılımcı" sayar ve aynı kullanıcının yeni oturumuna oda mesajı vermez. Katılmadan gönderme ve alma ise çalışır:

- Mesajlar kullanıcının bare JID'ine `pubsub#event` zarfı içinde gelir; istemci iç mesajı açar ve `id` / `stanza-id` ile tekrarı ayıklar. Çevrimdışıysa aynı zarf offline kuyruğa düşer ve push tetiklenir.
- Gönderme: `type=groupchat` mesajı doğrudan oda JID'ine, katılmadan. Gönderen kendi mesajını da zarfla geri alır.
- Grup geçmişi için oda MAM'i (`to=oda`) sorgulanır. Zarflı mesaj kullanıcının kendi arşivine **yazılmaz** (`user_mucsub_from_muc_archive: true`); "son yazışmalar" sorgusu grup mesajlarını oda arşivinden üretir. 50 kişilik grupta ölçülen etki: arşiv satırı 51 kat az, yoğun trafikte teslim gecikmesi saniyelerden milisaniyelere. Bedeli: çıkarılan üye ve silinen grubun üyeleri geçmişi sunucudan alamaz; grupta "sohbeti sil" yalnız istemcide `clearedAt` süzmesiyle görünür.
- Bu ayarda ejabberd çevrimdışı üyeye tek grup mesajı için iki push üretir; `ejabberd/modules/mod_mucsub_push_once.erl` bunu tek push'a indirir.
- Grup push'unda başlık grup adıdır, gövde sabittir. ejabberd bildirimde yalnızca oda JID'ini iletir, **gönderen adı gösterilemez**.

Tüm istemci sözleşmesi: [docs/mobile-integration.md](docs/mobile-integration.md).

## Kişiler ve kullanıcılar (Repzone API)

Kimin kiminle yazabileceği Repzone API'sinden gelir. Chat API, istek sahibinin kendi token'ıyla `RepzoneApi:TeamPath` (varsayılan `/api/Auth/Info/ChatMember`) ucunu çağırır, dönen ekip üyelerini kullanıcı olarak oluşturur ve karşılıklı kişi kuralları üretir (`RepzoneApi:CacheMinutes` kadar önbellek; `GET /chat/contacts?refresh=true` atlar). Kullanıcı ve tenant ilk istekte otomatik hazırlanır (`RepzoneApi:AutoProvision`), görünen ad, rol ve fotoğraf token claim'lerinden (`FullName`, `Role`, `PhotoPath`) güncellenir. Yönetici (`/admin`) kuralları ek olarak tanımlanabilir ve senkronla silinmez.

| Ayar (compose ortam değişkeni) | Anlamı |
|---|---|
| `REPZONE_API_BASE_URL` | Repzone API adresi (konteynerden erişilebilir olmalı) |
| `REPZONE_API_AUTOPROVISION` | `true`: kullanıcı ve tenant otomatik hazırlanır |
| `DEV_REPZONE_SIGNING_KEY` | O API'nin `JWTSecret` değeri (kendin `.env`'e yaz) |
| `REPZONE_ISSUER`, `REPZONE_AUDIENCE` | O ortamın JWT issuer/audience değerleri (virgülle birden fazla yazılabilir) |

**Fake / gerçek mod.** `.env` içinde iki profil durur: `FAKE_REPZONE_*` (sahte Repzone API'si, testler için) ve `REAL_REPZONE_*` (gerçek dev API'si). `bash scripts/repzone-mode.sh fake|real` etkin değerleri (`REPZONE_API_BASE_URL`, `DEV_REPZONE_SIGNING_KEY`, issuer, audience) yazıp API'yi yeniden oluşturur. Otomatik testler (`api-e2e`, `retention-test`, `directory-test`, `push-test`) uydurma kimliklerle token ürettikleri için **yalnızca fake modda** çalışır; gerçek modda başlamayı reddeder, böylece gerçek API'ye sahte token gitmez.

Konsolda gerçek hesapla girince hesabın yanında token tanılaması görünür (imza, issuer, audience). Uyuşmayan bir şey varsa hangi `.env` değerinin düzeltileceğini söyler.

## Test konsolu

Geliştirmede (`Dev:Enabled`) API kendi içinden bir web test konsolu sunar: `http://localhost:5290/console/`. Üretimde kapalıdır (açıksa API başlamaz).

- Birden fazla hesapla aynı anda giriş (e-posta + parola, Repzone girişi `/dev/repzone/login` üzerinden), her hesap kendi XMPP bağlantısıyla yanında durur.
- Kişi listesi (Repzone'dan yenilenebilir), 1:1 sohbet ve geçmiş (MAM), grup oluşturma, üye ekleme/çıkarma, ayrılma, silme.
- Ham XMPP ve API günlüğü.
- Gerçek bir Repzone token'ı da yapıştırılabilir.

Gerçek Repzone API'n hazır değilse `poc/fake-repzone-api.mjs` aynı uçları taklit eder (`node poc/fake-repzone-api.mjs`, `REPZONE_API_BASE_URL=http://host.docker.internal:18095`). Demo kullanıcıları: `sup1@demo.test`, `sup2@demo.test`, `rep1..3@demo.test`, parola `Test1234`.

## Tablet veya telefonla yerel test

Aynı yerel ağdaki bir cihazdan denemek için `.env` içinde:

```
CHAT_API_BIND=0.0.0.0
CHAT_PUBLIC_HOST=<bilgisayarın yerel IP adresi>
```

ardından `docker compose up -d`. Windows güvenlik duvarında 5290 (API), 5222 (XMPP) ve istenirse 5280 (WebSocket) gelen bağlantılara izin verilmelidir. Mobil uygulama Chat API adresini (`http://<IP>:5290`) elle girer; XMPP adresi ve port `POST /chat/session` yanıtından gelir. Geliştirmede XMPP şifresizdir.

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
| `directory-test.mjs` | Repzone rehber senkronu (sahte Repzone API gerekir) |
| `presence-test.mjs` | Roster/presence, teslim ve okundu bilgisi (sahte Repzone API gerekir) |
| `retract-probe.mjs` | Geri almayı yalnız yazarın yapabildiği (sahte geri alma senaryoları dahil); doğrudan XMPP, her modda çalışır. `XMPP_WS`, `XMPP_API`, `PG_CONTAINER` ile başka sunucuya yönlendirilir |
| `clear-test.mjs` | Konuşmayı yalnız kendinden silme, birebir ve grup (sahte Repzone API gerekir) |
| `group-signals-probe.mjs` | Grupta gövdesiz tepki/teslim/okundu: iletim, arşiv, push; doğrudan XMPP, her modda çalışır |
| `prod-smoke.mjs` | Üretim yığını uçtan uca (bkz. `deploy/`) |
| `mucsub-probe.mjs`, `mucsub-send-probe.mjs` | MUC/Sub teslim davranışı (katılmadan gönderme, ölü katılımcı) |

`directory-test.mjs` ve konsol için sahte Repzone API çalışıyor olmalıdır: `node poc/fake-repzone-api.mjs`.

## Bilinen sınırlar ve notlar

- Compose ayarları geliştirme içindir (`ASPNETCORE_ENVIRONMENT=Development`, otomatik migration, sırlar `.env`'den). Üretimde sırlar Key Vault vb. yerden verilmeli, otomatik migration kapatılmalı, `ejabberd.yml` içindeki `push.localhost` gerçek alan adına çevrilmeli.
- Repzone JWT şu an simetrik anahtarla (HS256) doğrulanır; ileride JWKS'e geçmek daha güvenli.
- Grup üye sınırı API'de `Chat:MaxGroupMembers` ile zorlanır (varsayılan 200; kiracı ayarı `Chat:MaxGroupMembersCeiling` değerini aşamaz).
- `legacy-mssql/`: ejabberd'i SQL Server üzerinde çalıştırma denemesinin arşivi. Erlang ODBC büyük kolonları okuyamadığı için bırakıldı.

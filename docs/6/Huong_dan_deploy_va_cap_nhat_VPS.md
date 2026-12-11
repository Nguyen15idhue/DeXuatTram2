# Hướng dẫn Deploy & Cập nhật trên VPS

> Cập nhật: **08/10/2026**. Đây là tài liệu **chuẩn để vận hành** dự án **TMT-EGREEN (DeXuatTram2)**.
> Các file `Chuanbi_deploy.md` và `Cac_buoc_code_truoc_deploy.md` là **tài liệu lịch sử/quá trình** (còn nhắc `docker-compose.prod.yml`, baseline `01→44` — đã lỗi thời), chỉ dùng tham khảo.
> Đối tượng: deploy mới hoàn toàn trên VPS + cập nhật code về sau.

---

## 0. TL;DR

```bash
# 1) Cài Docker (nếu chưa)
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && newgrp docker

# 2) Clone ĐÚNG tên thư mục DeXuatTram2 (xem mục 3.1)
git clone https://github.com/Nguyen15idhue/DeXuatTram2.git
cd DeXuatTram2

# 3) Deploy 1 lệnh
chmod +x deploy.sh update.sh scripts/*.sh
./deploy.sh                     # web ở http://<IP>:8081

# 4) Có code mới
git pull && ./update.sh
#    (cần seed template BCĐX / index chatbot thì: RUN_EXTRAS=1 ./update.sh)
```

- Mật khẩu mặc định: `admin@station.com / 123456` → **đổi ngay**.
- MySQL: root `RootPass2026!`, app `station_app` / `AppPass2026!` → **đổi sau**.
- Truy cập ngoài: mở cổng `${WEB_PORT}` trên firewall/security group, hoặc dùng **Cloudflare Tunnel** (mục 8) để không phải mở cổng.
- Sau khi cập nhật frontend, phiên đã tải code có cơ chế phục hồi sẽ tự tải lại một lần nếu file trang cũ không còn; dữ liệu form chưa lưu có thể mất. Nếu vẫn lỗi, màn hình báo lỗi cho phép thử lại. Tab mở từ trước lần triển khai đầu tiên của cơ chế này cần tải lại thủ công một lần.

---

## 1. Thành phần & script

| File | Vai trò |
|---|---|
| `deploy.sh` | Deploy lần đầu: tạo `.env` → build → nạp datadir MySQL → import seed → **áp migration còn thiếu** → chạy 3 service. |
| `update.sh` | Cập nhật code: chạy migration mới → build lại (`docker build --provenance=false` cho `frontend/`+`backend/`) → `up -d` (backend, frontend, mysql). Seed BCĐX + index chatbot **mặc định tắt** (bật bằng `RUN_EXTRAS=1`). |
| `scripts/migrate.sh` | Quản lý migration `database/*.sql` (tracking bảng `schema_migrations`). |
| `scripts/sync-data.sh` | Đồng bộ dữ liệu dev → VPS (chạy trên máy dev). |
| `docker-compose.simple.yml` | Stack production: `frontend` (nginx `:80`), `backend` (`Dockerfile.prod`, `:3000`), `mysql` (`8.0.44-debian`). |
| `backend/Dockerfile` / `backend/Dockerfile.prod` | Cài ImageMagick bên trong backend image và kiểm tra khả năng chuyển đổi JPEG/PNG/GIF/WebP khi build; không cần cài thêm phần mềm trên host VPS. |
| `docker/mysql-datadir.tar.gz` | Datadir MySQL init sẵn (khởi động nhanh, **không chứa bảng app**). |
| `docker/station_lite_dump.sql` | **Base schema + data cấu hình + 4 user seed** (xem mục 7). |
| `docker/mysql-init/01-app-user.sh` | Tạo user `station_app` (chỉ chạy khi volume MySQL trống hoàn toàn). |
| `docker/docker-compose.pma.yml` | phpMyAdmin (tùy chọn). |

`.env` do `deploy.sh` tạo và **bị gitignore** — không commit, không bị `git pull` ghi đè.

Migration `275` tạo bảng nhật ký sửa chi tiết đề xuất. Trang `/admin/proposals/sua-chi-tiet/:id` và API đọc/lưu chỉ SUPER_ADMIN; cờ `PROPOSAL_DETAIL_EDIT_ENABLED` mặc định tắt. Sau khi sao lưu và áp dụng migration `275`, có thể bật cờ để sửa từng trường thông thường đã hỗ trợ. Khi cờ tắt, trang báo không thể tải hoặc lưu. Không coi việc áp migration là bật tính năng. `update.sh` sẽ áp migration pending, nên cần xem xét và sao lưu trước khi chạy.

API đọc dùng snapshot MySQL cho đề xuất, trường cấu hình và các bản ghi liên quan; schema cột được kiểm tra riêng qua `information_schema`. Trang và API lưu hiện hỗ trợ từng trường liên hệ, vị trí, chủ sở hữu, mã đề xuất, các trường người và trường động đơn giản (text, số, ngày, boolean, email, điện thoại, URL). Trường động danh mục, người, bảng, trụ và tài liệu chưa mở qua API lưu; không dùng service nội bộ để chỉnh trực tiếp dữ liệu thực. Lưu chỉ ghi trường đã chọn và audit trong cùng giao dịch; cập nhật sequence khi mã phù hợp. Các trường người hiển thị độc lập với chủ sở hữu `user_id`. Trạng thái chỉ sửa bằng nút Đổi trạng thái; thông tin vận hành sửa tại ON trạm. Trụ chốt có ON và tài liệu đã ký chưa được hỗ trợ tại trang này. Kiểm thử bằng `RUN_DETAIL_EDIT_SQL_TEST=1 node --test backend\tests\proposalDetailEditReadSql.test.js` với MySQL thử nghiệm riêng, `DB_NAME` bắt đầu bằng `detail_edit_test_`; test tạo và xóa schema fixture riêng.

Khi cờ được bật, hai luồng sửa nội dung đề xuất thông thường admin/owner kiểm tra nhật ký `proposal_detail_edit_audits` dưới khóa trước khi ghi; nếu có lượt sửa đặc quyền sau lúc đọc, trả 409 và yêu cầu tải lại. Phải áp dụng migration `275` trước khi bật cờ; nếu thiếu bảng, các lượt sửa này báo lỗi thay vì bỏ qua kiểm tra. Các writer/worker khác chưa được bảo vệ đầy đủ; cần xem xét đồng thời khi sử dụng phần đã mở.

Theo kế hoạch, khi sửa chủ đề xuất bắt buộc chọn tài khoản tồn tại, không được xóa chủ. Service thử nghiệm có chuyển các yêu cầu đang mở xác định là của chủ cũ; với đề xuất cũ chưa có chủ, chỉ chuyển task không có người nhận được ghi rõ dành cho người đề xuất. Tác vụ mơ hồ và chuyên môn không tự chuyển. Các luồng tạo yêu cầu dành riêng cho chủ qua `createRequest` lấy chủ hiện tại tại lúc ghi; luồng chấm điểm dùng khóa đề xuất hiện có. Chưa bảo đảm phối hợp với mọi luồng tạo và xử lý task nên vẫn chưa được bật API lưu.

### 1.1 Redis và email chuẩn bị cho bảo mật

Redis là hạ tầng chuẩn bị; SMTP được dùng cho OTP email khi bật riêng tính năng ở mục 1.4. Chưa có CAPTCHA đăng nhập. Access/refresh token dùng MySQL khi bật cấu hình phiên ở mục 1.2, không phụ thuộc Redis; chỉ luồng OTP phụ thuộc SMTP. Không dùng Redis không persistence này làm nguồn duy nhất để thu hồi phiên.

1. Tạo mật khẩu Redis riêng cho từng môi trường bằng `node -p "require('crypto').randomBytes(32).toString('hex')"` hoặc `openssl rand -hex 32`. Ghi 64 ký tự hex vào `REDIS_PASSWORD` trong `.env` gốc, không chia sẻ hoặc commit. Giữ `REDIS_ENABLED=false` nếu chưa muốn kết nối.
2. Với Gmail, bật xác minh hai bước và tạo [mật khẩu ứng dụng](https://support.google.com/accounts/answer/185833?hl=vi). Tính năng có thể không khả dụng tùy chính sách tài khoản. Trong `.env` gốc đặt `MAIL_ENABLED=true`, `SMTP_USER` và `MAIL_FROM` là địa chỉ Gmail, `SMTP_PASSWORD` là mật khẩu ứng dụng; giữ `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`. Cổng 587 dùng `SMTP_SECURE=false` và bắt buộc STARTTLS. Không dùng mật khẩu đăng nhập Gmail thông thường. Cần outbound TCP 465 hoặc 587; Google có thể giới hạn hoặc chặn gửi, và có thể thu hồi mật khẩu ứng dụng khi đổi mật khẩu tài khoản.
3. Sau khi cấu hình Redis, đặt `REDIS_ENABLED=true`, build lại backend để cài dependency, rồi khởi động profile riêng. Local dùng:

   ```bash
   docker compose -f docker-compose.yml --profile security up -d redis
   docker compose -f docker-compose.yml up -d --build backend
   docker compose -f docker-compose.yml exec backend node scripts/test-redis.js
   docker compose -f docker-compose.yml exec backend node scripts/test-mail.js
   ```

   Trên VPS, sau khi cập nhật `.env`, chạy `./update.sh` để build backend rồi:

   ```bash
   docker compose -f docker-compose.simple.yml --profile security up -d redis
   docker compose -f docker-compose.simple.yml exec backend node scripts/test-redis.js
   docker compose -f docker-compose.simple.yml exec backend node scripts/test-mail.js
   ```

   Lệnh thử email hỏi địa chỉ nhận qua terminal và gửi thư thử; SMTP chấp nhận không đảm bảo thư tới hộp nhận, cần kiểm tra Inbox/Spam. Không chạy thử gửi thư khi chưa có người nhận đồng ý. `update.sh` không tự bật profile Redis. Thay `.env` sau khi container đã chạy cần recreate backend/Redis tương ứng để nạp cấu hình mới; thao tác này làm gián đoạn service liên quan.
4. Redis không mở cổng host, dùng ACL và mạng nội bộ không mã hóa. Mật khẩu vẫn có thể bị người có quyền Docker/host xem; hạn chế quyền Docker và bảo vệ `.env`. Redis không lưu đĩa: restart mất dữ liệu; giới hạn 128 MB `noeviction`. Chưa triển khai TLS, replication hay high availability.
5. `LOGIN_TURNSTILE_SECRET_KEY` và `VITE_LOGIN_TURNSTILE_SITE_KEY` là tên dành riêng cho đăng nhập về sau, hiện chưa được sử dụng. Không thay các biến CAPTCHA form khách hiện có. Vite cần site key tại lúc build khi chức năng đăng nhập được triển khai; đặt biến runtime Nginx không thay nội dung bundle.

Nếu chạy Node trực tiếp, dùng `REDIS_HOST`/`REDIS_PORT` của Redis có thể truy cập từ máy đó; Redis Compose ở trên không publish cổng host. Các script kiểm tra trong container dùng cấu hình môi trường của backend. Không ghi secret, nội dung thư hoặc địa chỉ nhận vào log ứng dụng.

---

### 1.2 Phiên access token / refresh token

Khi phiên đã bị xóa khỏi DB (hết hạn hoặc bị dọn), logout vẫn trả thành công và trình duyệt kết thúc phiên ngay; không còn trạng thái treo `pendingLogout` hay nút “Thử xác nhận đăng xuất”. Trang đăng nhập tự thu hồi best-effort trạng thái cũ rồi cho đăng nhập, không cần xác nhận “Tôi hiểu phiên cũ có thể chưa được thu hồi”. Thao tác chỉ dọn trạng thái phía trình duyệt, đồng bộ các tab cùng origin và không xóa cookie trình duyệt tin cậy; nếu server không phản hồi, phiên cũ có thể còn hiệu lực phía server nên vẫn nên thu hồi qua quản lý phiên. Mật khẩu/OTP áp dụng như bình thường.

Backend xử lý logout idempotent: phiên đã hết hạn, đã thu hồi hoặc đã bị xóa vẫn trả `200` và xóa cookie; khi trình duyệt còn cookie trùng tên ở path khác, backend chọn đúng cookie khớp `sessionId` để thu hồi. Cookie thiếu hoàn toàn cũng trả `200`; chỉ cookie thuộc phiên khác (lệch `sessionId`) mới trả `401` và client coi như đã đăng xuất cục bộ. Các lỗi phiên do router xử lý có header `X-Auth-Request-Id`; dùng mã này đối chiếu log `[AuthSession] Session rejected` để phân biệt cookie thiếu/trùng, lệch phiên, hết hạn, thu hồi hoặc refresh không khớp. Log không chứa cookie/token hay thông tin tài khoản; lỗi từ middleware có thể chưa có mã này. Không cần migration hoặc đổi secret cho bản sửa này; cập nhật backend trước, rebuild frontend sau và tải lại các tab cũ. Kiểm thử: `node --test frontend\src\features\identity\sessionCoordinator.test.js frontend\src\features\identity\sessionRequest.test.js`, `npm --prefix backend run test:auth:integration` và `npx playwright test FE-local-session-auth --project=chromium --workers=1` với Vite thử phiên cô lập.

Mỗi lần `/refresh` được tính là hoạt động: backend xoay refresh token và gia hạn `expires_at` thêm 7 ngày (không ghi nhớ) hoặc 30 ngày (ghi nhớ) trong cùng transaction, nên máy ngủ hoặc tắt máy trong hạn phiên vẫn tự khôi phục khi mở lại, không phải đăng nhập lại. Bản trước gọi `recordActivity` sau khi đã xoay token nên mọi `/refresh` trả `401` (hash cũ không còn hợp lệ), khiến người dùng bị đăng xuất sau khoảng 15 phút hoặc ngay khi máy ngủ quá hạn access token; các phiên đã dính lỗi này cần đăng nhập lại một lần sau khi cập nhật.

Backend giữ hash của refresh token liền trước trong `auth_sessions.previous_refresh_hash`/`previous_used_at` để chấp nhận lại chính token đó trong cửa sổ `REFRESH_ROTATION_GRACE_SECONDS` (mặc định 60, kẹp 0–300 giây). Mục đích: `Set-Cookie` của `/refresh` hoặc `/activity` trước đó có thể không tới trình duyệt (timeout, tab bị đóng, mất mạng); lần gọi kế tiếp bằng cookie cũ được xoay lại và trả cookie mới thay vì `401`. Chỉ token liền trước được chấp nhận; replay token cũ hơn vẫn bị từ chối, và sau một lần grace token liền trước đã đổi nên phát lại vẫn hỏng. Migration `276-auth-refresh-grace.sql` phải chạy trước khi khởi động backend mới. Frontend giữ trạng thái `active` khi refresh/activity lỗi tạm thời, không hạ xuống `uncertain` hoặc tự đăng xuất; `/refresh` và `/activity` có timeout 60 giây, chờ khóa tối đa 65 giây, tự thử lại một lần với lỗi mạng/timeout/5xx (không thử lại `401`/`403`/`429`/`503`); `/me` tự thử lại khi 5xx và vẫn có nút thử lại thủ công. Trạng thái `uncertain + sessionId` do bản cũ lưu lại được tự khôi phục thành phiên hoạt động khi mở lại, không thu hồi phiên.

Giữ chế độ cũ mặc định khi `AUTH_SESSION_ENABLED=false`. Không dùng `AUTH_SESSION_LOCAL_TEST` hoặc `VITE_LOCAL_SESSION_TEST` cho Docker/database thông thường. Cấu hình phiên đã hỗ trợ build production, nhưng phải nghiệm thu staging trước khi bật trên VPS.

**Docker local với DB hiện tại:**

1. Sao lưu database; xác minh migrations `268`, `269`, `270` đã chạy và có trong `schema_migrations`. Không dùng `mark-all` thay cho áp dụng SQL.
2. Chạy `node backend\scripts\configure-session-local.js --apply --origin=http://localhost:5173` từ thư mục gốc. Script chỉ cấu hình origin loopback, giữ DB và `JWT_SECRET`, tạo `ACCESS_TOKEN_SECRET` nếu trống, không in khóa.
3. `docker compose -f docker-compose.simple.yml up -d --build --no-deps backend frontend`.
4. Truy cập đúng `http://localhost:5173` (hoặc origin đã chọn); đăng nhập bằng tài khoản hiện có. Không dùng `127.0.0.1` thay cho `localhost` nếu cấu hình Origin là `localhost`. Không còn yêu cầu tên DB `auth_session_test_*`.

**Staging/VPS HTTPS**, đặt trong môi trường backend:

```env
AUTH_SESSION_ENABLED=true
AUTH_SESSION_ORIGIN=https://yourdomain.com
AUTH_SESSION_ALLOW_HTTP_LOCAL=false
AUTH_SESSION_LOCAL_TEST=false
VITE_LOCAL_SESSION_TEST=false
VITE_LOCAL_SESSION_MANUAL=false
```

Đặt `ACCESS_TOKEN_SECRET` riêng gồm 64 ký tự hex ngẫu nhiên, khác `JWT_SECRET`; không thay `JWT_SECRET` nếu cần chuyển tiếp JWT cũ. Không commit hoặc in khóa. Frontend và `/api` phải cùng origin. Compose simple truyền `AUTH_SESSION_ENABLED` thành build arg `VITE_AUTH_SESSION_ENABLED`; cần **rebuild frontend**, không chỉ restart. Nếu chạy Vite ngoài Docker, đặt `VITE_AUTH_SESSION_ENABLED=true` và `VITE_API_URL=/api` trong môi trường build.

`update.sh` cũng lấy cờ này từ cấu hình môi trường đã resolve của Compose và truyền vào lượt build trực tiếp. Nếu tự chạy `docker build` frontend, phải thêm `--build-arg VITE_AUTH_SESSION_ENABLED=true` khi backend bật phiên; thiếu tham số sẽ build giao diện đăng nhập cũ. Kiểm tra Network sau đăng nhập: phiên mới gọi `/api/auth/session/login`, cookie `tmt_refresh` là HttpOnly, access token chỉ nằm trong bộ nhớ (không có trong Local Storage). Script cấu hình local đặt `VITE_API_URL=/api`.

Backend kiểm tra schema phiên trước khi mở cổng. Lần khởi động đầu khi bật phiên đặt hai mốc bền vững: chính sách mật khẩu và kết thúc JWT cũ sau 30 ngày theo đồng hồ MySQL. Restart/bật lại không gia hạn các mốc. Login cũ còn dùng trong giai đoạn chuyển tiếp nhưng token mới cấp bị chặn ngày hết hạn ở mốc này; đăng ký dùng endpoint phiên mới. JWT cũ, gồm URL tệp cũ, bị từ chối sau mốc; bản frontend mới yêu cầu đăng nhập lại, không tự chuyển JWT trong storage sang phiên mới. Mật khẩu đã có `password_changed_at` tính 90 ngày từ mốc đó; thiếu ngày đổi tính từ ngày bật chính sách.

Cookie refresh dùng HttpOnly, SameSite Strict và Secure trên HTTPS; kiểm tra Origin chính xác và `X-TMT-Session: 1`. HTTP chỉ được phép khi bật `AUTH_SESSION_ALLOW_HTTP_LOCAL=true` và origin frontend là loopback, kể cả image Docker chạy `NODE_ENV=production`; không mở HTTP cho tên miền/IP LAN. Backend trong Docker bind mạng container bình thường và giữ các worker nghiệp vụ. Web Locks cần trình duyệt cập nhật. Video hướng dẫn nội bộ vẫn tạm ngừng trong phiên mới.

Trước VPS: backup DB/upload/cấu hình, thử migration và phục hồi backup trên staging; kiểm tra login, đăng ký, hết hạn mật khẩu, khóa/đổi mật khẩu, refresh đồng thời, nhiều tab, tải/upload/PDF/Excel và scope theo vai trò. HTTPS proxy phải giữ Origin, Cookie, Set-Cookie và không cache `/api/auth/session/*`. Rate limit hiện theo tiến trình; cần đánh giá ngân sách IP/NAT và số replica. Chưa nghiệm thu toàn bộ nghiệp vụ chỉ bằng kiểm thử đăng nhập.

Rollback phải được diễn tập: giữ image và secret cũ, không xóa bảng/cột phiên hoặc đặt lại mốc. Tắt phiên sẽ quay lại đường xác thực legacy và không còn thực thi chính sách/cutoff của phiên mới; không coi đây là rollback an toàn sau ngày cutoff hoặc khi cần thu hồi JWT cũ. Khi đó ưu tiên sửa tiến tới hoặc tạm bảo trì. Không tự phục hồi bản DB cũ đè dữ liệu nghiệp vụ phát sinh sau triển khai.

Kiểm thử cấu hình: `node --test backend\tests\sessionConfig.test.js frontend\vite.session.test.js`. MySQL cô lập: `npm --prefix backend run test:auth:integration`. Browser bản build Docker: `npx playwright test FE-session-deployment --project=chromium --workers=1`, chỉ chạy loopback, cần `E2E_BASE_URL`, `SESSION_TEST_EMAIL`, `SESSION_TEST_PASSWORD` của tài khoản fixture riêng, không dùng tài khoản thật trong test.

Khi bật OTP theo mục 1.4, JWT legacy và phiên chưa qua OTP bị chặn ngay, không chờ cutoff 30 ngày. Không tắt cờ để quay về password-only sau khi DB đã ghi mốc OTP.

### 1.3 Quản lý phiên và kế hoạch nghiệm thu local

**Màn hình quản lý phiên:** đăng nhập SUPER_ADMIN → Hệ thống → Quản lý phiên (`/admin/sessions`). Sidebar chỉ hiện khi frontend bật phiên mới. API `/api/admin/auth-sessions` chỉ được gắn khi backend bật phiên mới; cả API và route frontend chặn mọi role khác, kể cả ADMIN.

- SUPER_ADMIN xem và thu hồi phiên của mọi tài khoản, kể cả SUPER_ADMIN khác. Bộ lọc tên/email, tài khoản, trạng thái kết hợp AND; phân trang tại SQL. Danh mục chọn tài khoản dùng options đang hoạt động hiện có; tìm kiếm bảng và trạng thái Tất cả vẫn bao gồm phiên của tài khoản bị khóa.
- Hiển thị tài khoản, mã phiên rút gọn, phiên hiện tại, ghi nhớ, thời gian tạo/hoạt động/hết hạn, trạng thái và lý do thu hồi. API không trả access token, refresh token, hash hoặc mật khẩu; response không cache.
- **Thu hồi phiên** chỉ ảnh hưởng phiên mới đã chọn; **Đăng xuất tất cả** tăng `users.token_version` và đánh dấu phiên trong cùng transaction, nên chặn cả JWT cũ. Có thể chọn một tài khoản đang hoạt động để thu hồi tất cả ngay cả khi bảng chưa có phiên mới của tài khoản đó.
- Thu hồi tất cả dùng phiên bản tài khoản từ danh sách. Xung đột trả 409 và phải kiểm tra lại trước khi xác nhận lần nữa. Backend khóa tài khoản và kiểm tra lại quyền/phiên người thực hiện; thao tác ghi không tự gửi lại khi lỗi mạng.
- Có xác nhận trước thao tác; nếu bao gồm phiên đang dùng thì cảnh báo và đưa về đăng nhập, đồng bộ các tab cùng phiên. Thu hồi áp dụng với yêu cầu tiếp theo, không thu hồi dữ liệu đã tải hoặc hoàn tác yêu cầu đã bắt đầu. Không đổi mật khẩu hoặc khóa tài khoản; đăng nhập mới sau thao tác vẫn được phép.
- `revoke_reason` lưu loại thu hồi; log vận hành `[SessionAdmin]` ghi ID người thực hiện/tài khoản và số phiên, không ghi token. Nhật ký bảo mật bổ sung được mô tả ở mục 1.9; đây là ghi sau transaction, có thể thiếu khi lỗi.
- Đây là danh sách phiên còn được lưu, không phải lịch sử đăng nhập hoặc danh sách thiết bị vật lý. “Còn hiệu lực” không có nghĩa đang online; trạng thái phản ánh tài khoản, phiên bản token, thu hồi và hạn DB tại lúc tải. Worker có thể dọn phiên hết hạn. Chưa thu thập IP/User-Agent hoặc giới hạn thiết bị; OTP/browser trust được bổ sung riêng ở mục 1.4.

**Nguyên tắc nghiệm thu:**

1. Dùng đúng origin local đã cấu hình và browser context/profile riêng. Không đổi đồng hồ máy, cutoff chung hoặc thời gian/mật khẩu của tài khoản thật để giả lập hết hạn.
2. Các ca thay đổi mật khẩu/khóa/thu hồi/chuyển tài khoản chỉ dùng tài khoản giả chuyên dụng. Các ca thay đổi nghiệp vụ dùng dữ liệu giả trong môi trường cô lập; không thao tác trên hồ sơ đang dùng.
3. Với mỗi lỗi, ghi bước tái hiện, role, đường dẫn API, HTTP status và thông báo đã che thông tin nhạy cảm. Không chụp/lưu access token, refresh cookie, mật khẩu hoặc payload khách hàng. Tắt Playwright trace khi chạy với backend local có dữ liệu hiện tại.
4. Chạy tự động trước, sau đó test tay các luồng còn thiếu. Nghiệm thu local không thay thế HTTPS/proxy, NAT/rate limit, migration/khôi phục backup và kiểm thử staging.

| Nhóm | Thao tác nghiệm thu | Kết quả bắt buộc | Bằng chứng tự động / phần cần test tay |
|---|---|---|---|
| Đăng nhập và lưu token | Đăng nhập, F5, mở tab mới, đăng xuất | Login gọi `/auth/session/login`; refresh cookie HttpOnly; không có access token trong Local Storage; các tab cùng phiên đăng xuất | `FE-session-deployment`; người dùng đã thử đăng nhập và một số tệp, cần tiếp tục các nhóm dưới |
| Access token 15 phút | Gần hết hạn, tiếp tục đọc dữ liệu | Refresh thành công, cookie rotation, không gián đoạn màn hình; không yêu cầu đăng nhập lại khi phiên còn hiệu lực | `FE-session-management` dùng đồng hồ browser riêng trước ngưỡng hết hạn; có thể bổ sung test tay để tab >15 phút rồi thao tác |
| Không hoạt động / ghi nhớ | Kiểm tra hạn 7 ngày/30 ngày; máy ngủ/tắt máy trong hạn phiên | `/refresh` khi access token gần hết hạn được tính là hoạt động và gia hạn phiên thêm 7/30 ngày trong cùng transaction; `/activity` chỉ ghi tương tác thật, tối đa một lần/60 giây giữa các tab; mở lại trình duyệt trong hạn phiên tự khôi phục, không cần đăng nhập lại | MySQL integration (refresh liên tiếp trả 200 và gia hạn) + unit coordinator + kiểm tra trình duyệt với cookie phiên; không chờ nhiều ngày hoặc chỉnh DB đang dùng |
| Nhiều tab / chuyển tài khoản | Hai tab truy vấn, đổi tài khoản ở tab còn lại | Không dùng token hoặc hiển thị response của tài khoản trước; không gửi lại thao tác ghi/stream | Unit coordinator/transport và browser session harness; test tay đổi tài khoản với hai tài khoản giả |
| Quản lý phiên | SUPER_ADMIN xem, lọc, phân trang, hủy xác nhận, thu hồi phiên khác | Một phiên bị chặn access/refresh, phiên khác còn dùng; danh sách không lộ token/hash; thời gian đọc từ DB UTC | MySQL integration + `FE-session-management`; test tay thêm trên màn hình hẹp |
| Đăng xuất tất cả | Thu hồi tài khoản có nhiều phiên và tài khoản chỉ dùng JWT cũ | Access/refresh/JWT cũ đều bị chặn; phiên mới sau đó đăng nhập bình thường; bản xác nhận cũ trả 409 | MySQL integration; browser kiểm tra tự thu hồi và đăng xuất nhiều tab |
| Quyền quản lý | ADMIN/SALES/CTV/NPP/MKT vào URL hoặc gọi API trực tiếp | Không thấy menu; frontend không mở màn hình, API trả 403; khách trả 401 | MySQL integration kiểm tra mọi role; browser kiểm tra ADMIN |
| Mật khẩu / khóa | Đổi/reset mật khẩu, khóa/mở khóa tài khoản giả; mật khẩu quá hạn | Phiên trước bị vô hiệu; quá hạn chỉ được đổi mật khẩu rồi đăng nhập lại, không truy cập nghiệp vụ | MySQL integration; `FE-session-local-acceptance` đổi mật khẩu qua Profile thật và kiểm tra tab/access cũ; harness cô lập kiểm tra quá hạn, không sửa ngày của tài khoản thật |
| Tệp và nghiệp vụ | Ảnh, PDF nhiều trang, DOCX/Excel, upload, download, ZIP, xuất Excel; xem bản đồ/đề xuất/Lead theo role | Tệp được phép mở/tải đúng, ngoài quyền bị chặn; không mang dữ liệu tài khoản trước sau đổi phiên | Đã bổ sung DOCX/Excel thật trên Docker, upload/preview/download API khớp bytes và UI ngoài quyền; harness cô lập đạt PDF 3 trang/Range và ZIP khớp bytes. Chưa thay thế kiểm thử các endpoint xuất Excel/ZIP nghiệp vụ và scope từng phân hệ |
| Mất mạng / lỗi server | Tắt mạng khi đọc; thử hủy thu hồi; mô phỏng lỗi ghi bằng fixture | Hiện lỗi rõ, không báo thành công hoặc tự gửi lại lệnh; khi không chắc kết quả phải tải lại kiểm tra | Unit transport/coordinator; test tay đọc và thao tác trên phiên giả |
| Chuyển tiếp / restart | Kiểm tra cutoff trên DB thử, restart backend local | Cutoff/chính sách không gia hạn; token cũ bị chặn đúng mốc; worker nghiệp vụ vẫn chạy ở chế độ thường | MySQL integration kiểm tra ranh giới; không thay cutoff DB hiện tại để thử |

**Lệnh kiểm thử có thể chạy lại:**

```powershell
node --test backend\tests\accessTokens.test.js backend\tests\refreshTokens.test.js backend\tests\sessionConfig.test.js frontend\src\features\identity\sessionCoordinator.test.js frontend\src\features\identity\sessionRequest.test.js
npm --prefix backend run test:auth:integration
```

Integration tự tạo/dọn MySQL riêng, cần image `mysql:8.0.44-debian`. Các kiểm tra quản lý phiên được gọi trong integration, gồm cạnh tranh refresh/thu hồi, phiên còn lại, JWT cũ, tài khoản không có phiên mới, xung đột phiên bản và tự thu hồi.

Browser trên bản build Docker cần `E2E_BASE_URL=http://localhost:5173`, `SESSION_TEST_EMAIL`/`SESSION_TEST_PASSWORD` của **SUPER_ADMIN giả riêng**, và `SESSION_TEST_ADMIN_EMAIL`/`SESSION_TEST_ADMIN_PASSWORD` của **ADMIN giả riêng** trong môi trường tiến trình chạy test:

```powershell
npx playwright test FE-session-deployment FE-session-management --project=chromium --workers=1 --trace=off
```

Bài test thu hồi toàn bộ phiên của SUPER_ADMIN fixture, không dùng tài khoản vận hành. Người chạy phải tạo/dọn đúng hai tài khoản giả và phiên của chúng; không in credentials. Dọn fixture sau kiểm tra kể cả khi test lỗi.

**Nghiệm thu bổ sung đã chạy đạt:**

```powershell
$env:RUN_AUTH_MEDIA_BROWSER_TEST='1'
$env:RUN_AUTH_SESSION_BROWSER_TEST='1'
npm --prefix backend run test:auth:integration
Remove-Item Env:RUN_AUTH_MEDIA_BROWSER_TEST, Env:RUN_AUTH_SESSION_BROWSER_TEST
node --test backend\tests\securityInfrastructure.test.js
```

Integration dùng backend/MySQL/Vite riêng: PDF 3 trang lớn hơn 64 KiB có nhiều request Range, cuộn trang cuối; FileListPopup tải ZIP qua session và so toàn bộ bytes hai entry. Đây là harness thật, không phải API giả, nhưng không đại diện toàn bộ UI nghiệp vụ. SMTP unit test không gửi thư.

Hai ca trên **bản build Docker local** tự tạo/dọn đúng hai tài khoản CTV giả và các file của chúng, không đụng hồ sơ nghiệp vụ:

```powershell
$env:RUN_LOCAL_SESSION_ACCEPTANCE='1'
$env:E2E_BASE_URL='http://localhost:5173'
npx playwright test FE-session-local-acceptance --project=chromium --workers=1 --trace=off
Remove-Item Env:RUN_LOCAL_SESSION_ACCEPTANCE, Env:E2E_BASE_URL
```

Test chỉ chấp nhận loopback có origin trùng cấu hình phiên của `station-backend`, chặn request browser ra ngoài, tắt trace/video/screenshot. Cần container backend/frontend/MySQL đang chạy, schema hiện tại và dependencies Playwright/ExcelJS/JSZip đã cài. Đã đạt upload thật DOCX/XLSX, xem trước Word qua LibreOffice/PDF và bảng Excel, download API đúng bytes, UI chặn người khác, đổi mật khẩu Profile, đăng xuất tab khác và access cũ 401. Trang xem file không có nút download; download ở ca này kiểm qua API, còn download ZIP UI được kiểm trong harness ở trên.

Test tự cleanup theo ID/email fixture, gồm file PDF cache do Word preview tạo ra. Nếu bị cưỡng bức dừng hoặc cleanup báo lỗi, phải đối chiếu fixture của đúng lượt rồi dọn; không xóa tài khoản/file bằng wildcard. Không cần rebuild Docker cho thay đổi chỉ gồm test/tài liệu.

**Điều kiện trước VPS/giới hạn thiết bị:** kiểm thử tự động đạt, hoàn thành ma trận nghiệp vụ/tệp bằng các role thực tế cần dùng, không còn lỗi chặn đăng nhập/refresh/thu hồi hoặc rò dữ liệu khi đổi tài khoản. OTP local được triển khai riêng dưới đây; chưa giới hạn thiết bị hoặc triển khai VPS.

### 1.4 OTP email và trình duyệt tin cậy trên local

Code OTP đã bổ sung migration `271` và dùng trực tiếp phiên thông thường/DB local hiện tại, không yêu cầu cờ thử hoặc tên DB `auth_session_test_*`. Cấu hình riêng `AUTH_EMAIL_OTP_ENABLED`, `AUTH_BROWSER_TRUST_ENABLED`, `OTP_HMAC_SECRET` và SMTP phải hợp lệ. Không tự bật trên VPS khi cập nhật code.

Quy trình backup, áp dụng riêng migration, helper cấu hình, build/recreate và chuyển đổi một lần: [hướng dẫn OTP mục 11](./Ke_hoach_OTP_email_va_trinh_duyet_tin_cay.md#11-triển-khai-otp-và-sử-dụng-trên-local). Việc thu hồi toàn bộ phiên/JWT cũ cần xác nhận rõ; script chuyển đổi không chạy lại khi restart. Sau khi DB ghi mốc OTP, thiếu/tắt cấu hình OTP phải lỗi startup, không fallback password-only.

Browser mới: nhập mật khẩu → OTP email → tùy chọn tin cậy 30 ngày. Cookie proof HttpOnly, grant riêng mỗi tài khoản, không fingerprint hoặc suy loại thiết bị. Logout giữ trust; Profile/SUPER_ADMIN thu hồi grant sẽ hủy phiên liên kết. Đăng xuất tất cả và đổi password/email/status vô hiệu grant phiên bản cũ. Quản lý phiên bổ sung phương thức đăng nhập và liên kết browser, không trả secret/hash.

Kiểm thử tự động dùng MySQL tạm và SMTP capture, không gửi email thật. Người dùng tự đăng nhập kiểm tra Inbox/Spam trên local; kết quả giả lập không chứng minh SMTP giao thư thật. Chưa nghiệm thu toàn bộ nghiệp vụ, proxy HTTPS, khôi phục backup và giới hạn thiết bị trên production.

### 1.5 Checklist kiểm tra trước và sau khi triển khai phiên/OTP lên server

**Phạm vi:** checklist vận hành, không phải lệnh triển khai tự động. Local đã được người dùng xác nhận đăng nhập/nhận email thật và kiểm tra trust/thu hồi đạt. Server chưa được kiểm tra trực tiếp; mọi ô server bên dưới để trống cho đến khi có bằng chứng. Nhận thư ở Inbox hay Spam đều chấp nhận cho đợt này, nhưng chỉ mở được cổng SMTP chưa chứng minh gửi được thư.

#### A. Khảo sát server — chỉ đọc, chưa thay đổi

- [ ] Ghi nhận domain HTTPS/origin frontend thực tế, commit/image đang chạy và người thực hiện.
- [ ] Xác nhận đúng project Compose, container, DB và volume server; không dùng nhầm DB local/staging.
- [ ] Chạy các lệnh sau tại thư mục repo trên VPS và lưu kết quả đã che thông tin nhạy cảm:

  ```bash
  git status --short
  git rev-parse --short HEAD
  docker compose -f docker-compose.simple.yml ps
  bash scripts/migrate.sh status
  ```

- [ ] Xác định migration 268–271 nào thực sự đã áp dụng; kiểm tra schema và checksum tương ứng, không chỉ dựa tên file trong tracking. Nếu thiếu tracking, kiểm tra schema thủ công trước, không dùng `mark-all` để thay việc chạy SQL.
- [ ] Nếu bảng `auth_security_policy` đã có, đọc mốc mật khẩu/cutoff hiện tại; nếu bảng `auth_email_otp_policy` đã có, đọc `enabled_at`/`legacy_revoked_at`. Không đặt lại mốc để thử nghiệm.
- [ ] Xác nhận có quyền vận hành Docker/DB, xem log và truy cập SSH/console dự phòng khi không đăng nhập được web.

**Điểm dừng:** chưa rõ DB, migration hoặc chính sách OTP hiện tại thì chưa bật/tắt cờ và chưa chạy cập nhật.

#### B. Sao lưu và khả năng phục hồi

- [ ] Có backup nhất quán của DB (gồm triggers/routines), volume `uploads_data` gắn `/app/storage/uploads`, `.env`, thông tin proxy/chứng chỉ và các tệp cấu hình/credentials đang dùng.
- [ ] Backup chỉ người có quyền được đọc; không commit, gửi qua chat hoặc để trong thư mục web public.
- [ ] Ghi lại image/commit và cấu hình hiện tại; bảo đảm lấy lại được image đã chạy.
- [ ] Đã thử phục hồi DB và tệp trên môi trường riêng; đối chiếu được schema, bản ghi kiểm tra và tệp liên kết. Có file backup/tệp khác 0 byte chưa đủ để đánh dấu đạt.
- [ ] Chốt cửa sổ cập nhật, người phụ trách và cách tạm bảo trì nếu đăng nhập/SMTP gặp lỗi.

#### C. Cấu hình đích — chưa bật OTP bắt buộc

- [ ] `AUTH_SESSION_ENABLED=true`; `AUTH_SESSION_ORIGIN` là đúng origin HTTPS frontend, không có path/dấu `/` cuối; `AUTH_SESSION_ALLOW_HTTP_LOCAL=false`.
- [ ] `AUTH_SESSION_LOCAL_TEST=false`, `VITE_LOCAL_SESSION_TEST=false`, `VITE_LOCAL_SESSION_MANUAL=false`; không dùng helper cấu hình loopback cho VPS.
- [ ] `ACCESS_TOKEN_SECRET` hợp lệ 64 hex, khác `JWT_SECRET`; giữ khóa server đang dùng nếu chưa có kế hoạch xoay khóa. Khi bật OTP, `OTP_HMAC_SECRET` phải hợp lệ 64 hex và khác cả hai khóa này. Không sao chép nguyên `.env` local lên server.
- [ ] `FRONTEND_URL`, `BASE_URL` và `CORS_ORIGINS` khớp địa chỉ triển khai theo vai trò hiện có; frontend gọi cùng origin qua `/api`.
- [ ] Frontend build với `VITE_AUTH_SESSION_ENABLED=true`, không chỉ thay biến runtime Nginx. Compose simple và `update.sh` đã truyền build arg từ `AUTH_SESSION_ENABLED`.
- [ ] HTTPS hợp lệ; proxy giữ `Origin`, `Authorization`, `Cookie`, `Set-Cookie`, hỗ trợ Range/PDF và không cache API xác thực/dữ liệu riêng.
- [ ] Giữ `TZ=Asia/Ho_Chi_Minh` cho backend/MySQL; đồng hồ host/DB đồng bộ, không đổi giờ để giả lập hết hạn.
- [ ] Giai đoạn chỉ nghiệm thu phiên: OTP/trust vẫn tắt **chỉ khi DB chưa ghi mốc OTP**. Nếu DB đã bật OTP, phải giữ cấu hình tương thích, không quay về password-only.

#### D. Cập nhật schema/code và nghiệm thu phiên trước

- [ ] Chốt danh sách migration còn thiếu, thứ tự/phụ thuộc và tác động từng file; áp dụng có kiểm soát, ghi checksum theo cơ chế hiện có. Không sửa migration lịch sử, không drop/recreate bảng hoặc xóa volume.
- [ ] Lưu ý `update.sh` chạy **toàn bộ migration pending trước khi build** và gọi `up -d` cả stack. Không dùng nó như lệnh chỉ áp 268–271 khi còn migration khác chưa duyệt.
- [ ] Build code tương thích schema đã duyệt, recreate đúng service ứng dụng; không chạy worker cũ/mới trùng nhau. Không tự chạy fixture/integration trên DB server đang dùng.
- [ ] Health backend đạt:

  ```bash
  docker exec station-backend node -e "fetch('http://127.0.0.1:3000/health').then(r=>{console.log('HTTP',r.status);if(!r.ok)process.exitCode=1}).catch(()=>process.exitCode=1)"
  ```

  Health nằm ở `/health` backend, không phải `/api/health`. Backend production không cần publish cổng 3000 ra host.

- [ ] Browser gọi `/api/auth/session/login`; access token không nằm trong Local Storage, refresh cookie HttpOnly/Secure/SameSite Strict.
- [ ] Đăng nhập, F5, mở hai tab, refresh khi access token gần hết hạn, đăng xuất nhiều tab hoạt động đúng.
- [ ] SUPER_ADMIN quản lý phiên được; ADMIN và role khác không được vào quản lý phiên. Dùng tài khoản fixture riêng để thử thu hồi phiên/đăng xuất tất cả và kiểm tra phạm vi.
- [ ] Ảnh, PDF/Range, upload/download, DOCX/Excel/ZIP và các màn hình nghiệp vụ cần dùng hoạt động theo quyền; không lẫn dữ liệu khi đổi tài khoản.

#### E. Kiểm tra SMTP từ chính server

- [ ] Đặt `MAIL_ENABLED=true`, đúng SMTP host/port/user/password/from trong cấu hình bảo mật server. Gmail 465 dùng TLS (`SMTP_SECURE=true`); 587 dùng STARTTLS theo adapter hiện có.
- [ ] Sau khi recreate backend để nạp cấu hình mail, kiểm tra TCP từ container. Lệnh này không xác thực SMTP, không gửi thư và không in secret:

  ```bash
  docker exec station-backend node -e "const net=require('net');const s=net.createConnection({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT)},()=>{console.log('TCP SMTP OK');s.end()});s.setTimeout(10000,()=>s.destroy(new Error('Timeout')));s.on('error',e=>{console.error(e.code||e.message);process.exitCode=1})"
  ```

- [ ] Gửi một thư thử tới người nhận đã đồng ý bằng script trong image mới:

  ```bash
  docker compose -f docker-compose.simple.yml exec backend node scripts/test-mail.js
  ```

- [ ] SMTP chấp nhận và người nhận thực sự thấy thư, ở Inbox hoặc Spam đều được. Không chỉ dựa thông báo thành công trong terminal.
- [ ] Kiểm tra email các tài khoản quản trị cần dùng; có đầu mối hỗ trợ và quyền vận hành dự phòng nếu tài khoản mất quyền nhận email. Không đổi email/mật khẩu tài khoản thật chỉ để phục vụ test.

**Điểm dừng:** TCP thất bại, SMTP từ chối, không nhận được thư hoặc email quản trị chưa sẵn sàng thì chưa bật OTP bắt buộc.

#### F. Bật OTP — cần xác nhận riêng trước thời điểm chuyển đổi

- [ ] Đã đạt các cửa trên; chốt thời gian và thông báo phải đăng nhập lại. **Bật OTP sẽ chặn ngay JWT legacy và phiên chưa qua OTP**, không chờ cutoff 30 ngày.
- [ ] Đã xác định cách xử lý phiên/JWT cũ trên server. `activate-email-otp-local.js` chỉ nhận origin loopback, **không chạy trên VPS, không đổi origin HTTPS thành localhost để vượt guard**. Nếu cần đánh dấu thu hồi hàng loạt/tăng version bền vững như local, phải chuẩn bị và kiểm thử quy trình server riêng trước khi thực hiện.
- [ ] Bật `AUTH_EMAIL_OTP_ENABLED=true`, `AUTH_BROWSER_TRUST_ENABLED=true` và secret/SMTP hợp lệ; recreate backend để nạp cấu hình.
- [ ] Với tài khoản thử có email được đồng ý: đúng mật khẩu → nhận OTP thật → xác minh → vào ứng dụng; trước OTP không có phiên nghiệp vụ mới.
- [ ] Sai mật khẩu không gửi OTP; sai/hết hạn/dùng lại OTP bị chặn; gửi lại sau cooldown làm mã cũ mất hiệu lực. Không cố tình gửi hàng loạt hoặc chỉnh thời gian DB production để thử giới hạn.
- [ ] Chọn tin cậy, logout/login không cần OTP; browser profile mới cần OTP. Cookie challenge/browser HTTPS có prefix `__Host-`, HttpOnly/Secure/SameSite Strict.
- [ ] Profile quên browser hủy phiên liên kết; SUPER_ADMIN quản lý trust người khác, ADMIN không được. Mật khẩu hết hạn phải OTP trước rồi mới đổi mật khẩu.
- [ ] Restart có kiểm soát không reset mốc chính sách hoặc grant; không ghi OTP/password/token/cookie vào log, trace, ảnh chụp hoặc báo cáo nghiệm thu.

#### G. Theo dõi và quyết định bàn giao

- [ ] Theo dõi lỗi login/refresh, `OTP_SEND_FAILED`, rate limit, lỗi DB và khả năng gửi thư sau cập nhật; kiểm tra log có chọn lọc, che thông tin nhạy cảm.
- [ ] Nếu lỗi: ghi thời điểm, API, HTTP status, mã lỗi và bước tái hiện; không tự gửi lại liên tục hoặc báo thành công khi chưa rõ kết quả.
- [ ] Có phương án sửa tiến tới/tạm bảo trì và người hỗ trợ. Không tắt cờ OTP hoặc lùi về image không biết chính sách OTP để khôi phục password-only; không phục hồi DB cũ đè dữ liệu nghiệp vụ mới.
- [ ] Ghi kết quả `PASS / FAIL / CHƯA KIỂM TRA` cho từng cửa, người xác nhận và bằng chứng không chứa secret. Chỉ bàn giao khi các cửa bắt buộc đạt; chưa thêm giới hạn thiết bị trong đợt này.

**Việc làm đầu tiên trên server:** hoàn thành mục A và đối chiếu kết quả trước khi chốt lệnh migration/cutover. Không cần gửi toàn bộ `.env`, `docker inspect` hoặc `docker compose config` đã resolve vì có thể lộ secret.

### 1.6 Chuẩn bị source để cập nhật server qua Git

- Source không theo dõi `frontend/dist/` hoặc `frontend/vite.config.*.timestamp-*.mjs`. Đây là đầu ra build/cache Vite, có thể chứa đường dẫn máy local; Docker build lại từ `frontend/index.html`, cấu hình Vite và `frontend/public/`. Không cần push file build từ máy local.
- Giữ nguyên migration, kiểm thử, script bảo trì và các file dump/datadir mà `deploy.sh` đang tham chiếu; không coi chúng là file rác để xóa. Không dùng `deploy.sh` như lệnh cập nhật server hiện hữu.
- `.env`, các bản `.env.*` riêng, `credentials.json`, node_modules, upload, backup và kết quả test bị loại khỏi source theo quy tắc ignore. `.env.example` và hai file frontend `.env.development`/`.env.production` chỉ chứa cấu hình client công khai vẫn được giữ; không đặt secret backend trong biến `VITE_*`.
- Docker context frontend/backend loại các bản env riêng, log, coverage và cache sinh ra; frontend vẫn nhận hai file env công khai để giữ hành vi build/dev hiện có.

Trước khi commit/push, kiểm tra:

```bash
git status --short
git diff --check
git diff --stat
```

Chỉ commit các thay đổi đã rà soát, không đưa `.env` local lên server. Việc source đã dọn không có nghĩa server đã sẵn sàng bật phiên/OTP; thực hiện checklist 1.5, nhất là schema, HTTPS và SMTP.

Trên server, kiểm tra worktree rồi mới `git pull --ff-only`. Nếu Git báo file local bị sửa, bao gồm file build cũ từng được theo dõi, dừng để sao lưu/đối chiếu; không dùng `git reset --hard` hoặc `git clean` để ép cập nhật. Giữ `.env` và volume server hiện có. Đối chiếu migration trước khi chọn cách build/recreate; không chạy ngay `update.sh` khi còn migration pending chưa duyệt.

### 1.7 Kế hoạch quên và khôi phục mật khẩu

Xem [thiết kế và hướng dẫn bật khôi phục mật khẩu](./Ke_hoach_quen_va_khoi_phuc_mat_khau.md), đặc biệt mục 14: mã 6 số gửi đến email đã lưu, yêu cầu bằng email/SĐT, không tự đăng nhập và thu hồi phiên/trust sau reset thành công. Cờ backend `AUTH_PASSWORD_RECOVERY_ENABLED` mặc định false, key `PASSWORD_RECOVERY_HMAC_SECRET` riêng 64 hex; phải đối chiếu migration recovery và backup trước khi bật. Không coi các bước này là điều kiện đã nghiệm thu của bản OTP hiện tại; chưa tự áp dụng lên DB đang dùng hoặc server.

### 1.8 Kế hoạch tăng cường chống dò mật khẩu và bot

Đã có code bộ đếm MySQL tập trung, hạn mức login/OTP/recovery tách biệt, admission trước bcrypt và UI thời gian chờ; **chưa kích hoạt trên DB local đang dùng hoặc production**. Xem [mục 15 của kế hoạch chống dò](./Ke_hoach_chong_do_mat_khau_va_bot.md#15-code-đã-thực-hiện-và-cách-kích-hoạt-có-kiểm-soát) để biết migration `273`, `AUTH_ABUSE_MODE=observe|enforce`, khóa riêng và `AUTH_TRUST_PROXY` dạng JSON IP/CIDR. Mode rỗng giữ trạng thái chưa kích hoạt. Không tự bật Redis, CAPTCHA hoặc đổi phiên/OTP.

### 1.9 Nhật ký bảo mật và cảnh báo trong ứng dụng

- Trang `/admin/security-audit` và API tương ứng chỉ dành cho SUPER_ADMIN, không dùng tab thông báo chung. Nhật ký đọc `auth_security_events` của migration `271`: OTP/recovery/trình duyệt và sự kiện mới về đăng nhập mật khẩu thành công, thu hồi phiên, dùng lại refresh token, khóa/mở khóa, đổi role, đổi/reset mật khẩu qua quản lý user, hồ sơ cá nhân và mật khẩu hết hạn. Đăng nhập OTP/trình duyệt tin cậy dùng sự kiện hiện có; không ghi trùng. Không phải lịch sử đầy đủ của mọi đường thay đổi tài khoản; không backfill.
- Cảnh báo trực tiếp từ sự kiện thu hồi mọi phiên hoặc dùng lại refresh token. Trạng thái mới/đã tiếp nhận/đã xử lý lưu lịch sử người thực hiện trong `security_alert_reviews` (migration `274`), kiểm tra phiên bản để tránh ghi đè đồng thời. Dùng lại refresh token có thể do race, không tự kết luận tấn công. Không có cảnh báo theo ngưỡng, email hoặc hệ thống giám sát độc lập ở bước này.
- Sao lưu và kiểm tra migration `271`, `273`, `274` trước triển khai; `274` phụ thuộc bảng của `271`. Không tự áp migration lên DB đang dùng chỉ để thử; `update.sh` áp **tất cả migration pending**. Thiếu `271` thì nhật ký không khả dụng, thiếu `274` thì mục cảnh báo báo lỗi. Migration mới không bật chống dò; nếu `AUTH_ABUSE_MODE` tắt, thống kê ghi rõ không có dữ liệu. Thống kê 24 giờ theo bucket giờ, bỏ phần giờ đầu chưa đủ, chỉ phản ánh lớp chống dò mới và không chứng minh đã quan sát đủ 24 giờ.
- Nhật ký thao tác mới ghi sau transaction bằng kết nối giới hạn: lỗi ghi không hoàn tác thao tác, được log ở backend và các thao tác quản trị được nối sẽ báo cảnh báo. Có thể mất sự kiện khi tiến trình dừng hoặc DB lỗi; không được coi đây là audit đầy đủ hay cơ chế cảnh báo khi backend/MySQL ngừng. Lọc ngày theo UTC; thời gian hiển thị theo trình duyệt.
- Giữ chính sách hiện tại: sự kiện 90 ngày, metric 30 ngày; lịch sử xử lý cảnh báo bị xóa theo sự kiện gốc. Cleanup sự kiện chạy cùng worker phiên/recovery, hoặc worker riêng khi cả hai tắt; dọn theo lô nên dữ liệu quá hạn có thể chưa được xóa ngay. Không ghi token, mật khẩu, OTP, IP, email/SĐT hoặc request vào sự kiện mới.
- Kiểm thử: `node --test backend\tests\securityAudit.test.js`; `npm --prefix backend run test:auth:integration` dùng MySQL Docker tạm, kiểm tra migration và cập nhật trạng thái đồng thời; `npx playwright test FE-security-audit --project=chromium --workers=1` dùng Vite local và API giả lập. Cần nghiệm thu staging, proxy và giám sát độc lập trước khi dựa vào tính năng này trên VPS.

VPS có host Nginx trước frontend Docker cần xác minh real-IP/scheme và đóng đường đi tắt trước khi bật. `WEB_LISTEN` tùy chọn cho phép bind loopback; cấu hình tin host và burst ở `docker/nginx/*.example` chỉ là mẫu opt-in, không tự nạp. Nếu dùng `docker-compose.host-proxy.yml`, mọi lượt deploy/recreate về sau phải giữ override; `update.sh` mặc định chưa tích hợp override này. Chưa nghiệm thu tải/NAT/TLS/CDN/VPS thật; không xem kiểm thử cô lập là phê duyệt production.

## 2. Yêu cầu VPS

- Ubuntu 22.04 / 24.04 LTS, tối thiểu **2 vCPU / 2 GB RAM** (1 GB thì bắt buộc thêm swap — Vite build dễ OOM), 40 GB SSD.
- Docker Engine + Compose plugin.
- Mở **outbound 443** (backend gọi Turnstile / geocode / tile proxy).
- Mở **inbound** đúng 1 cổng web (`WEB_PORT`, mặc định `8081`) — **không** mở 3000/3306.

Swap (nếu RAM ≤ 2 GB):

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

---

## 3. Deploy lần đầu

### 3.1 Clone đúng tên thư mục

Docker Compose đặt tên volume theo **tên thư mục project** (viết thường). Repo dùng tên **`DeXuatTram2`** → project `dexuattram2` → volume `dexuattram2_mysql_data`, `dexuattram2_uploads_data`. `deploy.sh` và `sync-data.sh` mặc định theo tên này.

> Nếu bạn bắt buộc clone vào tên khác, phải sửa biến `VOL`/`PROJECT` trong `deploy.sh` và truyền `--volume=...` cho `sync-data.sh`. Cách an toàn nhất: **clone đúng `DeXuatTram2`**.

### 3.2 Chạy

```bash
git clone https://github.com/Nguyen15idhue/DeXuatTram2.git
cd DeXuatTram2
chmod +x deploy.sh update.sh scripts/migrate.sh scripts/sync-data.sh
./deploy.sh

# Tùy chọn
./deploy.sh --port=8088     # đổi cổng web
./deploy.sh --skip-schema   # KHÔNG import seed + KHÔNG chạy migration
```

Kết thúc script in ra link `http://<IP>:<WEB_PORT>` và tài khoản `admin@station.com / 123456`.

### 3.3 `deploy.sh` làm gì

1. Tạo `.env` (nếu chưa có): MySQL `station_app`/`AppPass2026!` + root `RootPass2026!`, `JWT_SECRET` random, `WEB_PORT`, domain = `http://<IP>:<PORT>`, `ENABLE_SWAGGER=false`.
2. Build images (tự retry legacy builder nếu gặp `DeadlineExceeded`).
3. Nếu volume MySQL **chưa có datadir** → nạp `docker/mysql-datadir.tar.gz` (chown `999:999`) → MySQL khởi động tức thì.
4. Khởi động MySQL, chờ `healthy` (tối đa ~6 phút).
5. Nếu DB **chưa có bảng `users`** → import `docker/station_lite_dump.sql`.
6. **Áp migration còn thiếu**: đánh dấu các file `database/*.sql` có số **≤ `DUMP_MAX_MIGRATION` (mặc định 44)** là "đã có trong dump", rồi chạy `migrate.sh run` cho phần **> 44**. Migration 187 là migration phá hủy nên bị bỏ qua mặc định; chỉ áp dụng sau khi đã xác nhận bản sao lưu.
7. Chạy backend + frontend.

Idempotent: chạy lại không mất dữ liệu và bỏ qua các bước đã làm.

> **Vì sao cần bước 6?** `docker/station_lite_dump.sql` là *base* (schema tới mốc ~44 + data cấu hình), không phải bản dump đầy đủ. Các migration 45+ tạo thêm bảng nghiệp vụ, cấu hình geocode và các cột mới (duyệt đề xuất, cấu hình bản đồ). Migration 187 tự tạo bản sao DB đã nén trước khi loại bỏ schema tích hợp cũ.

Để xác nhận và áp dụng migration 187 thủ công:

```bash
bash scripts/migrate.sh run --allow-destructive
```

Runner sẽ tạo file dump gzip và SHA-256 trong `backups/pre-oneoffice-removal/` trước khi chạy migration. Nếu dump lỗi hoặc container MySQL không sẵn sàng, migration sẽ không chạy. Sao chép backup ra nơi lưu trữ an toàn sau khi xác minh.

### 3.4 Kiểm tra sau deploy

```bash
# Container
docker compose -f docker-compose.simple.yml ps
docker exec station-backend date          # phải hiện +07 (TZ Asia/Ho_Chi_Minh)

# API sống
curl -s -o /dev/null -w "api=%{http_code}\n" http://127.0.0.1:8081/api/test   # mong đợi 200
docker exec station-backend convert -version  # ImageMagick có sẵn trong container backend

# DB: kiểm tra schema và các cột nghiệp vụ chính
docker exec -i station-mysql sh -c 'mysql -N -uroot -p"$MYSQL_ROOT_PASSWORD" station_management' <<'SQL'
SELECT COUNT(*) AS tracked FROM schema_migrations;
SELECT COUNT(*) AS tables FROM information_schema.tables WHERE table_schema='station_management';
SELECT COUNT(*) AS missing_review_cols FROM information_schema.columns
  WHERE table_schema='station_management' AND table_name='station_proposals'
    AND column_name IN ('reject_reason','reviewed_by','reviewed_at');   -- kỳ vọng 3
SELECT COUNT(*) AS missing_map_cols FROM information_schema.columns
  WHERE table_schema='station_management' AND table_name='map_configs'
    AND column_name IN ('renderer','tile_mode','retina','default_mode','layers_config','enable_3d'); -- kỳ vọng 6
-- Tính năng BCĐX (Quản lý tài liệu): kỳ vọng templates=3, có 2 bảng mới
SELECT COUNT(*) AS doc_templates FROM document_templates;          -- kỳ vọng 3
SELECT COUNT(*) AS doc_constants FROM document_constants;          -- kỳ vọng >= 9
SELECT COUNT(*) AS has_help_tables FROM information_schema.tables
  WHERE table_schema='station_management' AND table_name IN ('help_articles','assistant_knowledge'); -- kỳ vọng 2
SQL
```

> Số migration/bảng phụ thuộc lịch sử DB và việc có áp dụng migration 187 hay chưa; không dùng số đếm cố định để kết luận schema đã đủ.

Sau đó mở web bằng trình duyệt: login, vào `/map`, `/admin/proposals`, chuông thông báo, `/admin/map-config` — đảm bảo không lỗi console.

---

## 4. Cập nhật khi có code mới

Trên VPS:

```bash
cd ~/DeXuatTram2
git pull origin ui-redesign
./update.sh
```

`update.sh` tự: `migrate.sh run` (áp migration thường; migration 187 cần xác nhận riêng) → build lại → `up -d` (backend, frontend, mysql). Dữ liệu giữ nguyên.

> **Seed template BCĐX + index kho tri thức chatbot đã TẮT mặc định** (update nhanh, ổn định). Khi cần chạy 2 bước này: `RUN_EXTRAS=1 ./update.sh`.
> **Build**: `update.sh` build trực tiếp bằng `docker build --provenance=false -f frontend/Dockerfile.prod` và `-f backend/Dockerfile.prod` (lấy tên image từ `docker compose config --images`), fallback `COMPOSE_BAKE=false docker compose build`. Cách này tránh lỗi `DeadlineExceeded: context deadline exceeded` của `docker compose build` (bake) hay gặp trên VPS chậm.

Nếu `git pull` báo "local changes would be overwritten":

```bash
git checkout -- .
git pull origin ui-redesign
./update.sh
```

### 4.1 Deploy nhanh fix nhỏ (`scripts/hotfix.sh`)

Fix nhỏ (code JS/CSS thuần đã push, không migration/deps/Docker) không cần `update.sh` (~5 phút):

```bash
cd ~/DeXuatTram2
./scripts/hotfix.sh
```

Script tự: kiểm tra cây sạch → `git pull` → so diff với commit trước → có migration/`package*.json`/Dockerfile/compose/file lạ/file xóa thì **dừng và báo chạy `./update.sh`** → backend: `docker cp` từng file đổi vào container + restart (~10s boot, worker tự requeue job dở) → frontend đổi: rebuild riêng service frontend → verify `/api/test` = 200.

| Trường hợp | Dùng gì |
|---|---|
| Sửa `backend/src`, `frontend/src|public` (đã push) | `hotfix.sh` (backend <1 phút; có frontend ~3 phút) |
| Thêm/sửa `database/*.sql`, `package*.json`, Dockerfile, compose | `update.sh` |
| VPS có sửa tay chưa commit | Xử lý tay trước (script từ chối chạy) |

Quy tắc: không sửa tay trong container (mất khi recreate); lần `update.sh` sau rebuild image từ git nên container và image đồng nhất lại.

---

## 5. Cập nhật database (`migrate.sh`)

Thường **không cần chạy tay** (deploy.sh/update.sh đã chạy). Khi cần:

```bash
scripts/migrate.sh status          # xem file nào đã/chưa chạy
scripts/migrate.sh run             # chạy các file mới
scripts/migrate.sh mark <file>     # đánh dấu 1 file đã áp (không thực thi)
scripts/migrate.sh unmark <file>   # gỡ đánh dấu
scripts/migrate.sh mark-all --yes  # đánh dấu TẤT CẢ (chỉ khi DB cũ đã đúng schema mà thiếu tracking)
```

Quy tắc: migration viết **tiến tới**, đặt trong `database/`, đánh số tăng dần, **không DROP**, phải idempotent. DB trống thì **không** dùng runner (dùng datadir + dump).

> `migrate.sh` đọc `MYSQL_CONTAINER` từ biến môi trường (mặc định `station-mysql`) — hữu ích khi test với container khác.

---

## 6. Đồng bộ dữ liệu dev → VPS (`sync-data.sh`)

Chạy **trên máy dev**. Dùng khi muốn VPS có dữ liệu (user, trạm, đề xuất...) đã tạo trên dev.

```bash
bash scripts/sync-data.sh push --host root@<IP-VPS>
```

Mặc định **chỉ thêm** (bản ghi trùng PK/unique giữ theo VPS, không ghi đè), kèm đồng bộ uploads, và **backup VPS trước khi ghi** vào `/root/backups/`.

```bash
--no-uploads                 # chỉ DB, bỏ qua file
--full                       # GHI ĐÈ toàn bộ DB VPS bằng dev (chỉ khi thật cần)
--volume=<tên>               # nếu thư mục VPS không phải DeXuatTram2
--dry-run                    # xem trước
--yes                        # không hỏi xác nhận
bash scripts/sync-data.sh export --out dev.sql.gz   # xuất dev
bash scripts/sync-data.sh import dev.sql.gz --yes   # nhập vào dev
```

> **Bắt buộc**: trên VPS chạy `./update.sh` **trước** để schema đủ cột/bảng, rồi mới sync dữ liệu.

---

## 7. Ghi chú về seed DB (quan trọng)

- `docker/station_lite_dump.sql` = **base dump**: schema tới **mốc migration 44** + data cấu hình (forms/views/field_definitions/data_lists/map_configs/proposal_sequences) + **4 user seed** (SUPER_ADMIN/ADMIN/SALES/CTV). Không chứa thông tin xác thực bên ngoài hay dữ liệu nghiệp vụ.
- `deploy.sh` hoàn thiện schema bằng cách chạy các migration **> `DUMP_MAX_MIGRATION`**. Hằng số này nằm ở đầu `deploy.sh`:

  ```bash
  DUMP_MAX_MIGRATION=44   # dump phản ánh schema tới mốc này
  ```

- **Khi nào tăng `DUMP_MAX_MIGRATION`?** Khi bạn thay `docker/station_lite_dump.sql` bằng bản base mới (đã bao gồm thêm migration). Nếu **không** thay dump thì **không cần** đổi — cứ để 44, các migration mới tự chạy.
- **Tuyệt đối không** `mysqldump` toàn bộ DB dev rồi commit: dump có thể chứa API key geocode (`geocode_configs`) và dữ liệu/PII thật.
- `database/baseline/station_management_baseline.sql` là **artifact cũ** (16 bảng, mốc ~44), **không dùng** cho deploy hiện tại.

### 7.1 Vá VPS deploy bằng bản cũ (thiếu bảng)

Bản `deploy.sh` cũ chạy `mark-all` nên đánh dấu 45→67 là "đã chạy" mà **không thực thi** → DB thiếu một số bảng thông báo/cấu hình, geocode và các cột mới. Trên VPS đó, sau `git pull` chạy:

```bash
cd ~/DeXuatTram2

# Gỡ đánh dấu các migration CHƯA hề chạy (45→67), rồi áp thật
for f in database/4[5-9]*.sql database/5*.sql database/6*.sql; do
  [ -e "$f" ] && bash scripts/migrate.sh unmark "$(basename "$f")"
done
bash scripts/migrate.sh run
```

Nếu 1 file báo lỗi kiểu "Duplicate column/table" (nghĩa là phần đó đã có sẵn), đánh dấu nó rồi chạy tiếp:

```bash
bash scripts/migrate.sh mark <tên-file-vừa-lỗi>
bash scripts/migrate.sh run
```

Kiểm tra lại bằng truy vấn ở mục 3.4 (kỳ vọng `tracked=65`, `tables=22`).

### 7.2 `update.sh` dừng ở migration với lỗi `Unknown column` (mark mà không chạy)

Hiện tượng: `git pull && ./update.sh` chạy tới bước migration thì dừng, log kiểu:

```
[migrate] Chay 101-supplement-deadline-days.sql ...
ERROR 1054 (42S22): Unknown column 'supplement_deadline_at' in 'field list'
[migrate] LOI: Dung lai do loi. Sua script roi chay lai.
```

Nguyên nhân: các migration **phụ thuộc nhau** (97 tạo cột `supplement_deadline_at`, 101 mới dùng cột đó). Nếu 96–100 đã bị `mark` (đánh dấu "đã chạy") mà **không thực thi** — thường do tự `mark`/`mark-all` schema lên một mốc nào đó — thì migration sau sẽ thiếu cột/bảng.

Nếu log cho thấy `run` **nhảy thẳng tới `100-…`/`101-…`** mà bỏ qua `96-…`/`97-…`, đó là lỗi cũ của `migrate.sh`: `list_files` dùng `sort` chuỗi nên `100-*`/`101-*` đứng **trước** `95-*`…`99-*`, gặp lỗi là `break` luôn. Bản vá (`LC_ALL=C sort -V`) đã có trong repo — **`git pull` trước** rồi mới chạy lại.

Xử lý (mọi migration 96+ đều idempotent, có guard `information_schema` nên chạy lại an toàn):

```bash
cd ~/DeXuatTram2
git pull origin ui-redesign          # lấy bản vá migrate.sh (sort -V)

# Gỡ đánh dấu 96→101 rồi áp thật (đúng thứ tự số)
for f in database/9[6-9]*.sql database/10[0-1]*.sql; do
  [ -e "$f" ] && bash scripts/migrate.sh unmark "$(basename "$f")"
done
bash scripts/migrate.sh run
```

> Quy tắc chung: khi `update.sh` báo lỗi migration, **đừng** `mark` file đang lỗi nếu chưa xác minh schema — hãy `unmark` **toàn bộ nhóm phụ thuộc** rồi `run` lại. Lần `update.sh` lỗi sẽ
> **dừng trước bước build**, nên sau khi sửa migration **phải chạy lại `./update.sh`** để build + `up -d` (nếu không, web vẫn chạy image cũ).

Kiểm tra nhanh sau khi vá:

```bash
docker exec -i station-mysql sh -c 'mysql -N -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' <<'SQL'
SELECT COUNT(*) AS has_deadline_col FROM information_schema.columns
  WHERE table_schema='station_management' AND table_name='station_proposals' AND column_name='supplement_deadline_at';
SELECT COLUMN_TYPE AS status_enum FROM information_schema.columns
  WHERE table_schema='station_management' AND table_name='station_proposals' AND column_name='status';
SELECT `key`,`value` FROM proposal_lifecycle_configs WHERE `key` LIKE '%supplement%';
SELECT COUNT(*) AS tracked FROM schema_migrations;
SQL
```

Kỳ vọng: `has_deadline_col=1`; `status_enum` chứa `PRINCIPLE_APPROVED`; config `review_supplement_days=3`, `principle_supplement_days=15`, `supplement_webhook_url` (rỗng = tắt).

### 7.3 Tính năng mới theo mã nguồn (migration 104→139) — có cần làm gì thêm?

Từ mốc **104** trở đi, schema có thêm nhiều bảng mới (hướng dẫn/chatbot, tài liệu BCĐX). Chỉ cần `git pull && ./update.sh` là đủ để **chạy migration + build**, vì:

| Mốc | Thêm gì | `update.sh` tự lo? |
|---|---|---|
| 104 | `help_categories` / `help_articles` / `assistant_logs` (+ FULLTEXT) | ✅ chạy migration |
| 105–106 | `assistant_knowledge` / `assistant_code_knowledge` | ✅ migration (index kho tri thức chỉ chạy khi `RUN_EXTRAS=1 ./update.sh`) |
| 107–109 | mở role `guest`, `assistant_provider_configs`, `assistant_model_cache` | ✅ migration |
| 111 | `document_templates` / `document_constants` (Quản lý tài liệu BCĐX) | ✅ migration |
| 112 | chuẩn hoá hằng số BCĐX (`signer_tgd_*`) | ✅ migration |
| 113 | `document_template_versions` (lịch sử bố cục Word, rollback) | ✅ migration |
| 114 | gỡ autofill `chi_phi_lk.so_tien` (nhập tay + footer SUM) | ✅ migration |
| 115 | xác nhận hoàn thiện thông tin (`info_completed_at`, auto-hủy quá hạn) | ✅ migration |
| 116 | giới hạn gia hạn (`extend_max_times`/`extend_max_days_per_time`) | ✅ migration |
| 117–123 | import jobs (`import_jobs`/`import_jobs_rows`), activity station (`station_activity_logs`), trường triển khai trạm, mã trạm chờ (`pending_station_code`) | ✅ migration |
| 124–132 | Các bảng automation lịch sử; schema/dữ liệu tích hợp đã được gỡ bởi migration 187 | ✅ migration lịch sử |
| 133 | `proposal-transition-deadline` | ✅ migration |
| 134–137 | Leads/Journey (`business_journeys`, `leads`, `lead_assignments`, liên kết activity↔proposal) | ✅ migration |
| 138–139 | seed options MKT + role `MKT` | ✅ migration |
| 140–141 | Countdown 2 mốc; migration 141 là cấu hình cũ được dọn bởi migration 187 | ✅ migration lịch sử |
| 142–148 | Lead fields/forms/views, `leads.custom_data`, `customer_type`/`source` nullable, `created_at`/`updated_at` (read-only), công thức Tỉnh→Phường/Xã, `lead_code` UNIQUE + read-only (MKT pipeline) | ✅ migration |

**Riêng `document_templates` cần thêm file `.docx` mẫu** — migration chỉ tạo bảng, không tạo template. `deploy.sh` tự chạy bước **seed best-effort** sau khi `up -d`; **`update.sh` không còn chạy mặc định** (chạy `RUN_EXTRAS=1 ./update.sh`, hoặc chạy tay):

```bash
# deploy.sh tự chạy; update.sh cần RUN_EXTRAS=1; hoặc chạy tay:
docker compose -f docker-compose.simple.yml exec -T backend node scripts/seed-document-templates.js
```

Script lấy 3 mẫu `backend/templates/bcxd/{tdt,nq,lk}.docx` (có sẵn trong image) + mapping từ `build-bcxd-templates.js`, tạo bản ghi `files` + `document_templates`. **Idempotent**: đã có template theo `model` thì bỏ qua. Muốn cập nhật lại mapping (ghi đè) dùng `--force`:

```bash
docker compose -f docker-compose.simple.yml exec -T backend node scripts/seed-document-templates.js --force
```

Kiểm tra: vào `/admin/documents` (SUPER_ADMIN) phải thấy 3 mẫu "Báo cáo đề xuất TDT/NQ/LK"; hoặc:

```bash
docker compose -f docker-compose.simple.yml exec -T backend node /tmp/q-info.js   # TEMPLATES=[...] đủ 3
```

**Hằng số BCĐX** sửa tại `/admin/documents` (tab Hằng số) — không cần sửa code. Giá trị mặc định: `company_name`, `company_short`, `plan_tdt/lk/nq/npp`, `signer_ketoan`, `signer_tgd_tdt`, `signer_tgd_nq_lk`, `so_van_ban`.

**Sửa bố cục Word** (nút "Bố cục" ở bảng template): thêm vị trí trường, xóa trường (để trống), căn chỉnh đoạn (trái/giữa/phải/đều, thẳng hàng theo dòng trên, thụt lề/tab) và **lịch sử rollback**. Không cần seed — hoạt động ngay sau `update.sh` (schema 113). Lưu ý: mỗi lần sửa bố cục tạo 1 file `.docx` mới trong volume `uploads_data` (giữ mọi bản để rollback) — backup định kỳ xem mục 9.

**Chatbot hướng dẫn (tùy chọn)**: để bật, thêm vào `.env` trên VPS rồi `docker compose -f docker-compose.simple.yml up -d backend`:

```env
ASSISTANT_ENABLED=true
GEMINI_API_KEY=<key>            # provider chính
OPENROUTER_API_KEY=<key>        # dự phòng (tùy chọn)
```

Không có key thì nút chatbot vẫn ẩn (`GET /api/assistant/status` báo chưa cấu hình) — phần còn lại của app không ảnh hưởng.

> **Lưu ý file không commit**: `frontend/public/pmtiles/vietnam.pmtiles` (~300MB) bị gitignore. Nếu VPS dùng chế độ bản đồ self-host PMTiles thì phải copy file này thủ công (`docs/5/37`). Mặc định `map_configs` dùng provider online nên **không bắt buộc**.

---

## 8. Cloudflare & HTTPS

Mọi traffic qua Cloudflare bên ngoài; không còn reverse proxy nào khác trên VPS (Caddy đã xóa, xem 12.2).

### 8.1 Cách khuyến nghị — Cloudflare Tunnel (không mở cổng)

Cloudflare proxy (orange cloud) chỉ nhận các cổng `80, 8080, 8880...` / `443, 8443...` — **`8081` không nằm trong danh sách**, nên nếu giữ `WEB_PORT=8081` thì hãy dùng Tunnel.

```bash
# Trên VPS
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o /usr/local/bin/cloudflared
sudo chmod +x /usr/local/bin/cloudflared

cloudflared tunnel login
cloudflared tunnel create station
cloudflared tunnel route dns station station.yourdomain.com

sudo mkdir -p /etc/cloudflared
sudo tee /etc/cloudflared/config.yml >/dev/null <<'YML'
tunnel: station
credentials-file: /root/.cloudflared/<TUNNEL_ID>.json
ingress:
  - hostname: station.yourdomain.com
    service: http://localhost:8081
  - service: http_status:404
YML

sudo cloudflared service install
sudo systemctl enable --now cloudflared
```

Hoặc dùng giao diện **Cloudflare Zero Trust → Networks → Tunnels** (tạo tunnel, public hostname trỏ tới `http://localhost:8081`).

Sau khi có domain, cập nhật `.env` trên VPS rồi restart backend:

```env
CORS_ORIGINS=https://station.yourdomain.com
BASE_URL=https://station.yourdomain.com
FRONTEND_URL=https://station.yourdomain.com
```

```bash
docker compose -f docker-compose.simple.yml up -d backend
```

### 8.2 Cách khác — proxy orange-cloud + origin ở cổng được hỗ trợ

Nếu muốn dùng proxy DNS thường: đặt `WEB_PORT=8080` trong `.env` (cổng `8080` được Cloudflare proxy), mở 8080 trên firewall, DNS A record → IP VPS, bật proxy, SSL/TLS = **Flexible** (đơn giản) hoặc dựng reverse proxy trên `80/443` với **Cloudflare Origin Certificate** + SSL **Full (strict)** (an toàn hơn).

> **IP client thật**: sau Cloudflare (và qua Vite proxy) `app.set('trust proxy', 1)` có thể chưa đủ — IP dùng cho rate limit/ownership file có thể là IP proxy. Nếu cần chính xác, cân nhắc tăng số hop và cấu hình `CF-Connecting-IP`. Đây là cải tiến, không bắt buộc để chạy.

### 8.3 Bật lại Captcha (Turnstile) — tùy chọn

Mặc định tắt (`CAPTCHA_ENABLED=false`, key trống). Muốn bật:

1. Tạo Turnstile site/secret gắn domain trên Cloudflare.
2. `.env`: `CAPTCHA_ENABLED=true`, `TURNSTILE_SECRET_KEY=<secret>`.
3. `frontend/.env.production`: `VITE_TURNSTILE_SITE_KEY=<site_key>` → **phải rebuild frontend** (`./update.sh`).
4. Cần HTTPS thật (Tunnel/proxy đã có).

---

## 9. Vận hành & Backup

```bash
# Trạng thái / log
docker compose -f docker-compose.simple.yml ps
docker compose -f docker-compose.simple.yml logs -f
docker logs -f station-mysql

# Dừng / chạy lại (giữ dữ liệu)
docker compose -f docker-compose.simple.yml down
docker compose -f docker-compose.simple.yml up -d
```

**Backup định kỳ** (tên volume theo project `dexuattram2`):

```bash
mkdir -p /root/backups

# Database (đọc mật khẩu từ container, không lộ ra lệnh)
docker exec station-mysql sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --set-gtid-purged=OFF "$MYSQL_DATABASE" | gzip' \
  > /root/backups/db-$(date +%F).sql.gz

# File uploads
docker run --rm -v dexuattram2_uploads_data:/data -v /root/backups:/backup busybox \
  tar czf /backup/uploads-$(date +%F).tar.gz -C /data .
```

Restore:

```bash
# DB
gunzip -c /root/backups/db-2026-09-14.sql.gz | \
  docker exec -i station-mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"'

# Uploads
docker run --rm -v dexuattram2_uploads_data:/data -v /root/backups:/backup busybox \
  tar xzf /backup/uploads-2026-09-14.tar.gz -C /data
```

> **KHÔNG** dùng `docker compose ... down -v` (xoá volume → mất dữ liệu).

---

## 10. Bảo mật (VPS public)

1. Đổi mật khẩu `admin@station.com` **ngay**; xoá/khoá tài khoản test (`*@example.com`, `sales_test@...`).
2. Đổi mật khẩu MySQL mặc định (`RootPass2026!`, `AppPass2026!`) nếu muốn.
3. Giữ `ENABLE_SWAGGER=false`.
4. Không mở MySQL (3306) / backend (3000) ra ngoài.
5. Giữ `CAPTCHA_ENABLED=false` chỉ khi chưa cần; bật khi public rộng.

---

## 11. Xử lý sự cố

| Hiện tượng | Cách xử lý |
|---|---|
| Web không mở | `docker compose -f docker-compose.simple.yml ps`; mở đúng `WEB_PORT` trên firewall (hoặc kiểm tra Tunnel `systemctl status cloudflared`). |
| Lỗi `Failed to fetch` khi login | Backend chưa chạy: `docker start station-backend`; xem `docker logs --tail 40 station-backend`. |
| Backend `Exited` | Thường do DB thiếu bảng/cột. Chạy `scripts/migrate.sh status` và `scripts/migrate.sh run`. |
| MySQL `unhealthy` / chậm | Chạy lại `./deploy.sh` (tự nạp datadir, chờ tối đa ~6 phút). |
| Build lỗi `DeadlineExceeded` | `update.sh` đã dùng `docker build --provenance=false` để tránh lỗi bake/provenance. Nếu vẫn lỗi: chạy lại `./update.sh`; cùng lắm `sudo systemctl restart docker`. |
| Import kẹt `Waiting for schema metadata lock` | Dừng backend trước khi import: `docker kill station-backend`. |
| Log MySQL `mbind: Operation not permitted` | Vô hại, bỏ qua. |
| Đã deploy bản cũ, thiếu bảng (`notifications`, `geocode_configs`...) | Xem **mục 7.1** (unmark 45→67 rồi `migrate.sh run`). |
| `update.sh` dừng ở migration: `Unknown column ... in 'field list'` | Migration phụ thuộc bị mark mà chưa chạy → xem **mục 7.2** (unmark 96→101 rồi `run`, sau đó **chạy lại `./update.sh`** để build). |
| `migrate.sh run` báo "DB da co du lieu nhung chua co tracking" | Chỉ khi schema đã đúng: `scripts/migrate.sh mark-all --yes` rồi `run`. Nếu DB còn thiếu bảng thì làm theo mục 7.1. |
| `/admin/documents` không có mẫu báo cáo / xuất BCĐX báo "Chưa cấu hình template" | Seed template chưa chạy. Chạy tay: `docker compose -f docker-compose.simple.yml exec -T backend node scripts/seed-document-templates.js` (xem mục 7.3). |
| Chatbot hướng dẫn không hiện nút | Chưa cấu hình `GEMINI_API_KEY`/`ASSISTANT_ENABLED=true` trong `.env` (xem mục 7.3). |

Kiểm tra nhanh:

```bash
docker ps -a --filter "name=station-"
curl -s -o /dev/null -w "api=%{http_code}\n" http://127.0.0.1:8081/api/test   # 200
```

---

## 12. Phụ lục

### 12.1 phpMyAdmin (tùy chọn)

```bash
docker compose -f docker/docker-compose.pma.yml up -d
ssh -L 8082:127.0.0.1:8082 root@<IP-VPS>   # rồi mở http://localhost:8082
```
Đăng nhập `root` / `RootPass2026!` (hoặc `station_app` / `AppPass2026!`).

### 12.2 Caddy (đã loại bỏ)

Dự án dùng Cloudflare bên ngoài nên Caddy không còn cần thiết: file `Caddyfile` và service `caddy` đã xóa khỏi mọi nhánh (chỉ còn trong lịch sử git); 2 volumes mồ côi (`dexuattram2_caddy_data`, `dexuattram2_caddy_config`) đã xóa trên VPS. Không dùng `--profile tls` nữa.

### 12.3 Kiến trúc deploy hiện tại

```
Cloudflare (Tunnel/Proxy)
        │  https://domain
        ▼
[host] WEB_PORT (mặc định 8081)
        ▼
container station-frontend (nginx :80 — static build từ Dockerfile.prod)
   ├── serve SPA (React)              → proxy /api, /tiles (proxy_read_timeout 300s)
   ▼
container station-backend (:3000)    → container station-mysql (:3306)
```

> `docker-compose.simple.yml` dùng `frontend/Dockerfile.prod` (build static bằng Vite + phục vụ bằng **nginx**, map `"${WEB_PORT:-8081}:80"`), kèm `frontend/nginx.conf` proxy `/api`, `/tiles`, `proxy_read_timeout 300s` (đủ cho các request dài như đồng bộ Sheet). `frontend/Dockerfile` (Vite dev server) chỉ dùng khi phát triển local.

Nginx dùng DNS nội bộ Docker (`127.0.0.11`, cache 10 giây) để cập nhật địa chỉ backend khi container được tạo lại. Khi sửa cấu hình này, cần build lại image frontend; cấu hình trong container cũ không tự cập nhật.

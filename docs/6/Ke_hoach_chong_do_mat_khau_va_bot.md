# Kế hoạch tăng cường chống dò mật khẩu và bot

## 1. Trạng thái và phạm vi

**Đã triển khai code và kiểm thử cô lập; chưa bật trên Docker local đang dùng hoặc production.** Mục 15 ghi phạm vi thực hiện, kết quả và các cổng nghiệm thu còn lại.

Bối cảnh:

- Người dùng xác nhận đã thử thành công Quên mật khẩu, mail và OTP trên local. Điều này không thay thế nghiệm thu production.
- Production có một backend theo xác nhận của người dùng. Đã đối chiếu cấu hình Nginx host chuyển virtual host của dự án đến frontend Docker qua `127.0.0.1:8081`; CDN và toàn bộ đường/header thực tế vẫn cần kiểm thử trước enforcement.
- Người dùng thấy thư mục `.pm2` trong home của root và file Nginx trong source frontend trên server. Đây chưa phải bằng chứng PM2 hoặc cấu hình source đó đang phục vụ ứng dụng; phải xác minh tiến trình/container thực tế.
- Kết quả `docker ps` người dùng cung cấp xác nhận có các container `station-frontend`, `station-backend`, `station-mysql` đang chạy. Frontend publish cổng host 8081 vào cổng container 80; backend/MySQL không có host port mapping trong kết quả này. Chưa xác minh đường domain đến frontend, firewall hoặc có tiến trình host chạy thêm hay không.
- Đã có phiên MySQL, OTP email, browser trust và khôi phục mật khẩu. Giữ nguyên các cơ chế này.

Mục tiêu:

1. Hạn chế thử nhiều mật khẩu cho một tài khoản, thử một mật khẩu trên nhiều tài khoản và đổi email/SĐT để né giới hạn.
2. Bộ đếm không mất khi restart backend, không nhân hạn mức khi thêm backend.
3. Hạn chế tải bcrypt, truy vấn DB, gửi email và tạo tài khoản tự động.
4. Có thông báo thời gian chờ rõ ràng, không tự khóa vĩnh viễn tài khoản và không đánh bật phiên đang dùng chỉ vì có người thử sai.

Ngoài phạm vi:

- **Không thêm CAPTCHA đăng nhập/đăng ký/recovery trong đợt này:** không widget, key mới hay nhánh bypass. CAPTCHA của form khách hiện có không bị tắt hoặc sửa.
- Không triển khai giới hạn số thiết bị, fingerprint, Passkey, CSP/XSS hoặc thay đổi RBAC.
- Không đổi chính sách mật khẩu 90 ngày, thời hạn phiên/trust hoặc quy tắc thu hồi sau reset.
- Không mở thêm trang quản trị bảo mật, gửi email cảnh báo hàng loạt hoặc chặn cả IP khỏi API nghiệp vụ.

## 2. Cơ sở từ mã nguồn hiện tại

| Thành phần | Hiện trạng đã đối chiếu | Hướng xử lý |
|---|---|---|
| [Rate limit](../../backend/src/middlewares/rateLimits.js) | `express-rate-limit` chưa khai báo store riêng; bộ đếm trong tiến trình. Login phiên và đăng ký dùng chung limiter; nhóm OTP/đổi mật khẩu cũng dùng chung limiter | Tách theo công việc; bổ sung lớp tập trung, không thay toàn bộ limiter nghiệp vụ |
| [Router phiên](../../backend/src/modules/identity/session.routes.js) | Origin/header/no-store đã có; login kiểm tra mật khẩu trước OTP/trust | Giữ hợp đồng; đặt admission trước bcrypt |
| [OTP email](../../backend/src/modules/identity/emailOtpService.js) | MySQL: 5 lần sai/challenge, gửi cách 60 giây, 5 lần/giờ và 10 lần/ngày, ngân sách sai theo user | Giữ quota hiện có; thêm bảo vệ lưu lượng/IP, kể cả gửi tự động từ login/register |
| [Recovery](../../backend/src/modules/identity/passwordRecoveryService.js) | Có bucket MySQL theo IP/identifier/user, khóa đồng bộ và cửa sổ phút; quota riêng với OTP đăng nhập | Tận dụng cơ chế phù hợp, không nhập hai ngân sách thành một |
| [Router recovery](../../backend/src/modules/identity/passwordRecovery.routes.js) | `state`/`cancel` cần lớp lưu lượng ngoài; `Retry-After` hiện dùng số cố định theo loại thao tác | Bổ sung bảo vệ ngoài và tính hạn chờ theo điều kiện thực tế |
| [Express](../../backend/src/app.js) | `trust proxy = 1`; parser chung 50 MB chạy trước router auth | Xác minh chuỗi proxy; giới hạn body auth trước parser chung |
| [Nginx frontend](../../frontend/nginx.conf) | Proxy `/api/`, nối thêm X-Forwarded-For; body chung 210 MB | Thêm location auth riêng, không hạ giới hạn upload toàn ứng dụng |
| [Compose dev](../../docker-compose.yml), [Compose simple](../../docker-compose.simple.yml) | Dev publish backend 3000; simple không publish backend | Không mặc định coi production giống dev hoặc coi có Nginx là đã chống gọi thẳng backend |
| [Redis](../../backend/src/platform/redis/client.js) | Có client tùy chọn; cấu hình hạ tầng hiện tại không persistence | Không bắt buộc bật Redis hoặc dùng nó làm nguồn duy nhất của hạn mức cần bền vững |
| [Coordinator phiên](../../frontend/src/features/identity/sessionCoordinator.js) | Có xử lý riêng cho một số lỗi/OTP, chưa có hợp đồng thời gian chờ thống nhất cho đợt này | Nối 429/503 vào đúng trạng thái, không làm mất challenge/phiên hợp lệ |

Đây là đối chiếu để thiết kế, không phải báo cáo rà soát lỗ hổng toàn hệ thống.

## 3. Kiến trúc đề xuất

### 3.1. Dùng MySQL hiện có, chưa đưa Redis vào đường xác thực

- MySQL là nguồn bộ đếm tập trung cho lớp chống dò mới; các backend dùng cùng DB và cùng khóa HMAC.
- Giữ MySQL làm nguồn phiên/OTP/recovery. Không chuyển session hoặc revocation sang Redis.
- Nginx chặn burst/body lớn trước ứng dụng; Express có lớp admission riêng để không chỉ phụ thuộc Nginx.
- Limiter trong bộ nhớ chỉ là cầu chì phụ, không được thay thế MySQL khi DB lỗi.
- Nếu số liệu vận hành chứng minh MySQL không đáp ứng, lập bước chuyển store riêng sau; không tự fallback Redis/MemoryStore hoặc reset hạn mức.

Lý do: hệ thống đã có quota MySQL và một backend; cách này tránh thêm dependency bắt buộc, đồng thời giữ hạn mức qua restart.

### 3.2. Thứ tự xử lý

```text
Proxy tin cậy, giới hạn burst/body
  → xác định IP đã chuẩn hóa
  → kiểm tra method/content-type/body nhỏ và Origin/header theo luồng hiện có
  → ngân sách IP/loại thao tác
  → validate và tra định danh bằng cơ chế hiện tại
  → kiểm tra proof browser trust nếu cần phân làn
  → admission nguyên tử theo định danh/tài khoản và dung lượng xử lý
  → bcrypt ngoài transaction/khóa DB
  → chốt kết quả bộ đếm
  → tiếp tục OTP/trust/đổi mật khẩu/cấp phiên theo quy tắc hiện có
```

Không giữ transaction hoặc khóa hàng trong lúc bcrypt, SMTP hay chờ người dùng. Không thêm `sleep` kéo dài request để phạt bot; trả 429 sớm.

## 4. IP thật và proxy — điều kiện bắt buộc trước production

Chưa chọn số hop hoặc CIDR tin cậy khi chưa biết cấu hình server.

### 4.1. Khảo sát chỉ đọc

- Vẽ đường thực tế từ trình duyệt qua CDN/Tunnel/proxy nếu có đến frontend và Express; xác định từng thành phần chạy trên host hay trong Docker. Không mặc định Express chạy bằng Docker hoặc PM2.
- Kiểm tra cấu hình Nginx/Tunnel và cổng listen/publish/firewall. Không xuất file chứa secret hoặc toàn bộ environment ra log.
- Ghi nhận proxy nào ghi đè header, proxy nào nối thêm, backend có đường truy cập ngắn hơn hay không.
- Từ hai mạng thử được phép, xác nhận cùng một client cho cùng IP hiệu lực; hai client không bị gộp thành IP container/proxy.
- Gửi header X-Forwarded-For/X-Real-IP/CF-Connecting-IP giả trong fixture: không được tự chọn IP hiệu lực.

#### Phân biệt thư mục PM2, source Nginx và cấu hình đang chạy

- `.pm2` thường chứa trạng thái/log của PM2 theo tài khoản hệ điều hành. Thư mục có thể còn sau khi ngừng dùng PM2 hoặc thuộc ứng dụng khác; không chứng minh backend hiện tại chạy qua PM2. PM2 là trình quản lý tiến trình, không thay thế reverse proxy.
- [Dockerfile production frontend](../../frontend/Dockerfile.prod) copy [nginx.conf trong source](../../frontend/nginx.conf) vào `/etc/nginx/conf.d/default.conf` **bên trong image/container frontend**. Nếu deploy theo [Compose simple](../../docker-compose.simple.yml), đây là Nginx dự kiến phục vụ frontend và proxy API.
- Vì vậy không thấy Nginx trong home của root là bình thường. Nginx host nếu có thường dùng `/etc/nginx/`; Nginx container có filesystem riêng.
- File source có trên server không chứng minh image đang chạy đã chứa bản đó. Khi có thay đổi cấu hình về sau, phải build lại image/recreate frontend theo quy trình được duyệt, không chỉ restart container cũ.

Các lệnh sau chạy **trên VPS Linux**, chỉ đọc để nhận diện sơ bộ:

```bash
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Ports}}'
ss -lntp
ps -eo pid,ppid,comm | grep -Ei 'nginx|node|pm2|cloudflared|haproxy|caddy|traefik'
systemctl is-active nginx cloudflared
```

Sau khi xác nhận đúng tên container frontend, có thể kiểm tra cấu hình Nginx chính của container dự kiến:

```bash
docker exec station-frontend nginx -t
docker exec station-frontend cat /etc/nginx/conf.d/default.conf
```

Đây chưa phải bằng chứng đủ về toàn bộ chuỗi proxy: cần đối chiếu thêm include Nginx, mapping cổng, Tunnel/CDN và đường truy cập thực theo checklist ở trên. `inactive`, unit không tồn tại hoặc không có Docker là thông tin khảo sát, không phải lý do tự cài/chuyển runtime.

Không dùng `pm2 list` làm phép thử đầu tiên vì CLI có thể tự khởi tạo daemon khi chưa có. Không chia sẻ nội dung dump/environment/log PM2 hoặc toàn bộ cấu hình dịch vụ vì có thể chứa secret. Không chạy `pm2 resurrect`, `pm2 delete`, dừng tiến trình hay xóa `.pm2` trong bước khảo sát. Nếu đồng thời có Node/PM2 và Docker, xác định ứng dụng/worker của từng tiến trình trước khi kết luận backend bị chạy trùng.

#### Bằng chứng runtime đã nhận và phần còn thiếu

Từ kết quả `docker ps` do người dùng cung cấp:

| Thành phần dự án | Mapping hiển thị | Kết luận giới hạn ở bằng chứng này |
|---|---|---|
| `station-frontend` | Host IPv4/IPv6 `8081` → container `80` | Frontend có cổng được publish trên host; chưa chứng minh Internet truy cập được vì còn firewall/lớp mạng |
| `station-backend` | `3000/tcp`, không có `host:port->...` | Backend có container đang chạy, không publish cổng 3000 ra host qua mapping Docker được hiển thị |
| `station-mysql` | `3306/tcp`, `33060/tcp`, không có host mapping | MySQL của dự án không publish các cổng đó ra host qua mapping được hiển thị |

`3000/tcp` đơn lẻ không có nghĩa cổng 3000 đang mở công khai. Ngược lại, không có host mapping không chứng minh container không thể bị truy cập qua host, mạng Docker, proxy hoặc cấu hình định tuyến khác.

Server còn có container Nginx khác với cổng host 8085/8086 và các ứng dụng khác. Không mặc định Nginx đó nằm trước dự án này; không sửa/dừng container, Redis, MySQL hay PM2 của ứng dụng khác để triển khai kế hoạch.

Kết quả `ss` tiếp theo do người dùng cung cấp xác nhận:

- Tiến trình tên `nginx` đang listen IPv4 trên cổng 80 và 443 của VPS.
- `docker-proxy` đang listen IPv4/IPv6 trên cổng 8081, khớp mapping frontend.
- Có endpoint Nginx 80/443 ngoài mapping frontend 8081.

Các kết quả kiểm tra tiếp theo do người dùng cung cấp đã bổ sung:

- Binary của master Nginx nhận 80/443 là `/usr/sbin/nginx`, parent PID 1; dòng khởi chạy không có `-c`/`-p` riêng.
- `nginx -T` tìm thấy file virtual host của dự án trong thư mục `/etc/nginx/sites-enabled/`.
- Trích cấu hình file đó có `listen 443 ssl`, `location /` và `proxy_pass http://127.0.0.1:8081`. File cũng có listener 80 cho domain, nhưng trích đoạn chưa đủ để kết luận hành vi HTTP redirect.
- Host Nginx đặt `Host $host`, `X-Real-IP $remote_addr`, `X-Forwarded-For $proxy_add_x_forwarded_for` và `X-Forwarded-Proto $scheme`.

Đoạn đã có bằng chứng cấu hình: Nginx host nhận HTTPS → `127.0.0.1:8081` → frontend Docker. Theo source dự án, Nginx frontend chuyển `/api/` đến `backend:3000`; vẫn phải đối chiếu cấu hình container thực tế khi nghiệm thu. CDN phía trước host và IP/header Express thực sự nhận chưa được kiểm chứng.

Không đổi `trust proxy` thành số hop cố định chỉ dựa số lớp Nginx, nhất là khi cổng 8081 có thể tạo đường vào ngắn hơn. Kết quả hiện có đủ để thiết kế lát triển khai theo mô hình hai proxy dự kiến; chưa thay thế kiểm thử IP/HTTPS thực tế.

Phần còn cần xác minh:

- Có CDN/Tunnel phía trước host không; có đường truy cập IP:8081 song song với domain không; cấu hình trên đĩa đã được tiến trình nạp hay còn thay đổi chưa reload.
- Nginx trong `station-frontend` đang nạp cấu hình nào và có proxy đến đúng backend hay không.
- IP/chuỗi proxy và scheme Express nhận qua đường domain và đường đi tắt nếu còn; thử cả header client tự chèn.
- Không cần tiếp tục điều tra PM2 chỉ vì thư mục tồn tại. Chỉ kiểm tra tiến trình host của dự án nếu có dấu hiệu chạy trùng ứng dụng/worker; không động vào ứng dụng khác.

Có thể thu hẹp kiểm tra socket trên VPS Linux, không cần thay đổi dịch vụ:

```bash
ss -lntp '( sport = :80 or sport = :443 or sport = :8081 )'
```

Kết quả cần ghi lại: runtime thực của ứng dụng, reverse proxy đang phục vụ domain, cổng publish/cổng thực sự truy cập được và cấu hình đang được nạp. Chỉ cập nhật phần IP/trust proxy và vị trí đặt ingress limiter theo kết quả; kiến trúc bộ đếm MySQL không phụ thuộc việc Node được quản lý bằng Docker hay PM2.

### 4.2. Quy tắc cấu hình

- Chỉ tin địa chỉ proxy trực tiếp và các hop thực sự do mình quản lý; không dùng `trust proxy=true` hoặc tin hop count một cách máy móc.
- Nếu dùng Cloudflare/Tunnel, chỉ nhận header tương ứng trên đường đã xác thực/giới hạn nguồn; không tin header Cloudflare từ Internet trực tiếp.
- Proxy ở biên tin cậy phải chuẩn hóa header đầu vào. Các hop sau nối/đọc theo cấu hình đã kiểm chứng.
- Với topology đã khảo sát, cần duyệt thay đổi cả virtual host Nginx host lẫn [Nginx frontend trong source](../../frontend/nginx.conf), không chỉ sửa file trong repo rồi coi là đủ.
- Host Nginx hiện nối thêm X-Forwarded-For; kế hoạch phải xác định lại nguồn tin cậy trước khi dùng chuỗi này để giới hạn. Nếu host là biên trực tiếp nhận Internet, chuẩn hóa từ địa chỉ socket; nếu có CDN thì xác minh nguồn CDN trước khi nhận IP khách.
- Nginx frontend trong source đặt lại X-Real-IP từ `$remote_addr` và X-Forwarded-Proto từ `$scheme`. Đường HTTPS host → HTTP container cần giữ đúng IP/scheme đã xác minh, không biến HTTPS thành HTTP ở lớp cuối; không tin trực tiếp header client để sửa vấn đề này.
- Với host Nginx đang dùng `127.0.0.1:8081`, ưu tiên giới hạn publish frontend production về loopback sau khi kiểm kê client/monitoring phụ thuộc truy cập trực tiếp và được duyệt. Kiểm tra cả IPv4/IPv6 và firewall; không tự đóng cổng trong bước khảo sát hoặc áp thay đổi đó cho dev/môi trường khác.
- Với Docker, không mặc định tin mọi container chỉ vì cùng subnet; đối chiếu thành viên mạng và ngăn backend bị gọi qua đường không dự kiến.
- Production không publish 3000 ra Internet. Dev còn cần cổng 3000 thì giữ luồng dev, không sao chép cấu hình đó lên server.
- Cấu hình riêng cho dev gọi trực tiếp và production qua proxy; giá trị sai phải báo lỗi, không tự đoán.

### 4.3. Chuẩn hóa khóa IP

- IPv4 và IPv4-mapped IPv6 của cùng địa chỉ phải cùng khóa.
- IPv6 đề xuất gom `/56`, dùng helper chuẩn phù hợp từ dependency hiện có sau khi kiểm tra API; không tự cắt chuỗi IPv6.
- IP không hợp lệ bị từ chối rõ ràng; không lấy nguyên header tùy ý làm khóa.
- `/56` chỉ là đề xuất ban đầu: phải thử với mạng IPv6/NAT thực tế, không dùng làm lý do chặn toàn mạng khỏi nghiệp vụ.

**Không bật enforcement dựa IP trên production nếu chưa qua bước này.**

## 5. Định danh, bộ đếm và tính nguyên tử

### 5.1. Khóa định danh

- Dùng chung quy tắc lookup với [auth.service](../../backend/src/modules/identity/auth.service.js) và [phoneVariants](../../backend/src/modules/identity/phoneVariants.js).
- Chuẩn hóa khoảng trắng/hoa thường của khóa email phù hợp với lookup hiện tại; không tự gộp dấu chấm hoặc hậu tố `+` của Gmail.
- SĐT `0`/`84`/`+84` tương đương phải dùng cùng khóa ngân sách.
- Khi tìm được user, thêm khóa theo `users.id`: email và SĐT của cùng tài khoản không có hai hạn mức độc lập.
- Tài khoản không tồn tại vẫn có khóa HMAC và cùng loại giới hạn. Không trả user ID, scope khóa hay lý do “tài khoản tồn tại” qua lỗi giới hạn.
- Không thay hành vi chọn tài khoản hoặc tự gộp tài khoản có SĐT trùng trong đợt này; dữ liệu mơ hồ phải được ghi nhận để xử lý riêng.

### 5.2. Lưu trữ đề xuất

Migration tiến tới tiếp theo, **dự kiến 273**, chỉ chốt số sau khi kiểm tra lại tại thời điểm code:

- Bảng bucket: scope/action/subject HMAC, mốc phút UTC, số lượt; unique key phục vụ upsert.
- Trạng thái cooldown: mốc bắt đầu chu kỳ, số sai đã chốt, `blocked_until`, phiên bản.
- Reservation ngắn hạn: ID ngẫu nhiên, các khóa ngân sách liên quan, trạng thái và hạn xử lý để chốt đúng một lần.
- Index cleanup; không lưu mật khẩu, OTP, email/SĐT/IP thô hoặc cookie/proof.
- Không sửa migration 271/272 hoặc thay kiểu bảng phiên hiện có chỉ để bổ sung limiter.

Bucket lưu lượng mới dùng cửa sổ trượt theo phút, tính bảo thủ phần biên tối đa dưới một phút. Retry-After phải tính theo chính thuật toán đó. Quota OTP theo giờ/ngày hiện có giữ nguyên cửa sổ hiện tại; không gọi chúng là rolling window.

### 5.3. Chống vượt ngưỡng bằng request song song

1. Lấy các khóa theo thứ tự cố định; kiểm tra và reserve ngân sách trong transaction ngắn.
2. Lượt đang xử lý cũng chiếm chỗ, không đợi bcrypt sai xong mới bắt đầu đếm.
3. Bcrypt xong: sai thì chốt lượt sai, đúng thì giải phóng phần dự phòng lỗi; lượt lưu lượng IP đã dùng không hoàn lại.
4. Nếu chỉ đầy vì request đang xử lý, trả hạn chờ ngắn; không tự kích hoạt cooldown dài như đã có 5 mật khẩu sai.
5. Backend chết giữa chừng: reservation hết lease được xử lý bảo thủ như lượt chưa xác minh, không tự làm mất lượt đã tiêu thụ. Chốt/cleanup không được đếm hai lần.
6. Nếu không chốt được kết quả, trả 503 và không cấp phiên từ đường login đó. Giữ các bất biến transaction của OTP/reset hiện tại.
7. Không giữ khóa qua bcrypt, không retry tự động toàn bộ login hoặc thao tác gửi email. Deadlock chỉ được retry phần transaction chắc chắn chưa có side effect, với số lần hữu hạn.

## 6. Chính sách và ngưỡng khởi đầu đề xuất

### 6.1. Đăng nhập và đăng ký

| Lớp | Ngưỡng đề xuất | Khi vượt |
|---|---|---|
| Login theo IP/prefix | 20 yêu cầu/phút, cộng chung session login và legacy login còn được phép | 429 đến khi ngân sách có chỗ; không xóa khi login đúng |
| IP + tài khoản/định danh, làn thường | 5 mật khẩu sai trong một chu kỳ tối đa 15 phút | Nghỉ 60 giây |
| Tài khoản/định danh trên mọi IP, làn chưa có trust hợp lệ | 20 mật khẩu sai trong một chu kỳ tối đa 15 phút | Nghỉ 5 phút cho làn chưa tin cậy |
| Làn có browser trust hợp lệ của đúng tài khoản | Ngân sách lỗi riêng theo IP + grant đã xác minh: 5 sai/chu kỳ tối đa 15 phút | Nghỉ 60 giây; vẫn chịu giới hạn IP và dung lượng xử lý |
| Password spraying theo IP | 30 định danh khác nhau có kết quả mật khẩu sai/15 phút | Nghỉ 5 phút cho login từ IP đó |
| Đăng ký | 5 yêu cầu/IP/giờ, 20/IP/ngày; 3 yêu cầu/email chuẩn hóa/giờ | 429; không dùng chung ngân sách login |
| Công việc bcrypt auth công khai | Trần tập trung khởi đầu 120 thao tác nghiệp vụ/phút; tối đa 2 thao tác đồng thời/backend, không xếp hàng vô hạn | 429 khi hết ngân sách; 503 khi quá tải tài nguyên |

Chi tiết bắt buộc:

- Các ngưỡng là cấu hình khởi đầu cho thử nghiệm, không phải số đo sức tải VPS. Nếu một thao tác thực hiện nhiều bcrypt, benchmark phải tính đủ chi phí đó.
- Trần bcrypt áp dụng login/register/đổi mật khẩu hết hạn/recovery confirm có xử lý bcrypt; không dồn refresh/activity/logout vào ngân sách này.
- Đề xuất dành 20/120 lượt cho làn có trust hợp lệ; làn thường tối đa 100, làn trust có thể dùng phần chung còn trống. Reserve nguyên tử, không cho client tự chọn làn bằng header.
- Công ty dùng chung IP có thể chạm ngưỡng dù không phải bot. Phải thử NAT trước khi chốt; không tạo ngoại lệ trắng theo role hoặc tắt toàn bộ limiter để sửa false positive.
- Chu kỳ lỗi kết thúc khi hết 15 phút hoặc khi hết cooldown đã kích hoạt; bắt đầu chu kỳ mới, không khóa lại ngay chỉ vì lịch sử chu kỳ cũ còn tồn tại.
- Request đang bị chặn không tăng số sai, không kéo dài `blocked_until`. Lịch sử tổng hợp vẫn giữ để quan sát.
- Không sửa `users.status`, không tăng token_version, không thu hồi session/trust chỉ vì thử sai.
- Mật khẩu đúng nhưng còn OTP/challenge không được coi là hoàn tất đăng nhập để xóa lịch sử. Đúng mật khẩu chỉ giải phóng reservation lỗi của chính lần đó.
- Khi hoàn tất đăng nhập, chỉ xóa chuỗi sai của chính IP/làn/định danh tương ứng; không xóa lưu lượng IP, quota mail, lỗi OTP/recovery hay lịch sử tấn công từ IP khác.

**Đánh đổi cần duyệt:** kẻ tấn công biết định danh vẫn có thể làm người dùng trên browser mới phải chờ bằng ngưỡng tài khoản tổng. Cooldown có giới hạn và không tự gia hạn không loại bỏ hoàn toàn targeted denial-of-service. Vì vậy phải có làn dành cho trust đã được xác minh; nếu chưa làm an toàn được làn này, chỉ quan sát ngưỡng tổng tài khoản, chưa bật chặn toàn tài khoản.

Làn trust chỉ kiểm tra proof/grant hiện có: đúng user, secret hash, chưa thu hồi/hết hạn, đúng token/email version. Nó **không** tự cấp phiên, tạo trust hoặc bỏ kiểm tra mật khẩu/chính sách mật khẩu. Bước cấp phiên vẫn xác minh lại theo luồng hiện tại. Cookie tự tạo, hết hạn, sai tài khoản hoặc bị thu hồi không được ưu tiên.

### 6.2. OTP và recovery

- Giữ nguyên 5 sai/challenge và các quota gửi/sai theo user/identifier hiện có; không reset qua resend, challenge mới, đổi alias hoặc restart.
- Lớp ngoài mới cho login OTP: verify 30 yêu cầu/IP/5 phút; gửi tự động + resend cộng chung 60 lần reserve gửi/IP/giờ. Quota user 5/giờ, 10/ngày và cooldown 60 giây vẫn thắng nếu chặt hơn.
- Login đúng mật khẩu, register và `/otp/resend` phải đi qua cùng cổng gửi login OTP; không chỉ giới hạn nút Gửi lại.
- Recovery giữ quota riêng hiện tại, gồm IP gửi 20/giờ và verify/confirm 30/5 phút. Không “nâng” quota cũ khi thêm lớp ngoài.
- Gửi SMTP thất bại/không rõ kết quả vẫn tiêu thụ lượt đã reserve; không tự hoàn lại để gửi vô hạn.
- Quota toàn hệ thống cho reserve email đề xuất 100/giờ cho login OTP và 100/giờ cho recovery, hai ngân sách riêng. Vượt quota báo lỗi/hạn chờ đúng luồng, không hứa đã gửi mail.
- Recovery public request vẫn 202 trung tính khi bị chặn bởi quota riêng của định danh/user; không biến quota tài khoản thành oracle qua status/header. Hạn mức IP/hệ thống công khai mới được trả 429 đồng nhất.
- Với recovery, hạn mức toàn hệ thống đếm cơ hội yêu cầu gửi, kể cả decoy/tài khoản không đủ điều kiện, trước khi phân biệt tài khoản; không chỉ trả 429 khi tìm thấy email thật. Vì vậy đây là trần yêu cầu, không phải số email thực gửi.
- Reserve mail gắn với operation/challenge và generation, chỉ tính một lần qua enqueue/worker. Hàng recovery đã xếp từ bản cũ cần đường chuyển tiếp được kiểm thử; worker không gửi thiếu kiểm tra hoặc tính hai lần cùng một lượt.
- Không đổi thời hạn OTP/proof, thứ tự verify/reset hoặc khả năng đối soát request đã thực hiện.

### 6.3. Các endpoint hỗ trợ

| Nhóm endpoint | Ngân sách/kiểm tra đề xuất | Bất biến |
|---|---|---|
| `recovery/state` không ID — capability | 120/IP/phút | Không truy vấn tài khoản hoặc giữ chỗ gửi mail |
| `recovery/state` có ID | 120/IP/phút và 30/proof đã xác minh/phút | Cookie/proof hợp lệ mới xem trạng thái; không đốt lượt nhập OTP |
| OTP/recovery cancel | 60/IP/phút, tách verify/resend | Chỉ hủy đúng challenge; không tự hủy vì 429 |
| Đổi mật khẩu hết hạn | 20/IP/5 phút, proof một lần và cổng bcrypt | Proof hợp lệ trước công việc hash; giữ xử lý một lần |
| Refresh | Giữ trần IP 600/phút; bổ sung 30/phiên đã xác minh/phút | Không logout hoặc rotate khi bị chặn trước xử lý |
| Activity | Giữ trần IP 600/phút; bổ sung 6/phiên đã xác minh/phút | Không coi 429 là phiên hết hạn |
| Logout | Giữ trần IP 120/phút, ngân sách riêng | Kiểm tra đúng session dự kiến; không bị cạn vì login/OTP |
| Đổi mật khẩu cá nhân có phiên | Kiểm tra mật khẩu hiện tại + ngân sách riêng theo user/phiên | Không gộp vào lỗi login; không thu hồi nhầm tài khoản |
| Auth path/method không hỗ trợ, JSON hỏng | Giới hạn ingress auth theo IP, trả lỗi chuẩn | Không tạo bucket từ ID tùy ý trong body |

Chỉ tạo khóa theo session/challenge/grant sau xác minh proof tương ứng. Chuỗi `sessionId` tùy ý không được tạo hàng DB vô hạn. Giữ limiter hiện có ở các đường không thuộc đợt thay thế.

## 7. Bao phủ endpoint và không mở lại đường cũ

- Session login và legacy login còn được phép phải dùng cùng cổng thử mật khẩu; không đi vòng bằng tên route khác.
- Nếu OTP bật hoặc cutoff đã tới, legacy login vẫn bị từ chối như hiện tại. Không chuyển request đó sang password-only.
- Đăng ký legacy đang bị vô hiệu hóa theo chế độ phiên phải tiếp tục bị vô hiệu hóa; không làm sống lại chỉ để áp dụng limiter.
- Kiểm tra mọi nguồn tạo challenge/gửi OTP: login, register, resend; không chỉ sửa frontend.
- Recovery request/resend/verify/confirm/state/cancel đều có lớp lưu lượng phù hợp, nhưng vẫn giữ quota và cookie riêng.
- Các bộ giới hạn `/api/auth` cha phải được đối chiếu để không vô tình cộng dồn làm refresh/logout chịu quota login. Giữ bảo vệ cho `/me`, profile và đường auth khác khi tách router.
- Test cả trailing slash, query string, method lạ, body array/object và đường route không tồn tại; không dùng cấu hình proxy theo prefix quá rộng làm mất bảo vệ.

## 8. Body nhỏ, bảo vệ CPU và phản hồi

### 8.1. Parser và tải

- Đề xuất giới hạn body **16 KiB** cho đúng các endpoint auth JSON được liệt kê; kiểm tra giới hạn byte của trường, không chỉ số ký tự.
- Đặt parser/guard auth trước parser chung 50 MB. Nginx auth có giới hạn tương ứng; không chỉ dựa Content-Length, phải chặn chunked/decompressed body vượt ngưỡng.
- Nginx dùng vùng ngân sách riêng cho login/register, OTP/recovery và duy trì/đăng xuất phiên; không dùng một zone auth nhỏ để bot login làm cạn lượt logout. Burst/rate cụ thể được chốt ở lát A theo topology và bài thử NAT.
- Payload quá lớn trả 413, media type không hỗ trợ trả 415; JSON lỗi trả 400. Request không hợp lệ vẫn chịu ingress budget.
- Không hạ 50 MB/210 MB toàn cục: giữ Excel, ảnh/video, tài liệu BCĐX, multipart và raw body CRM.
- Tài khoản không tồn tại chạy một dummy bcrypt có cùng cost hiện hành, sau admission; kết quả dummy không bao giờ được dùng để cấp phiên. Không tạo hash mới trên từng request giả.
- Giới hạn đồng thời trước khi vào công việc DB/hash; không tạo hàng chờ Promise không giới hạn. Câu SQL có timeout/lock wait hữu hạn thực sự, không dùng `Promise.race` rồi để truy vấn chạy ngầm vô hạn.
- Global quota bảo vệ tài nguyên có thể bị bot làm cạn và gây gián đoạn login hợp lệ; đây là cầu chì cuối cùng, phải quan sát và có cách vận hành, không quảng bá là chống DDoS.

### 8.2. Hợp đồng API

- 429: `success:false`, mã chuẩn `AUTH_RATE_LIMITED`, thông báo trung tính, `data.retryAt` UTC và `Retry-After` giây làm tròn lên.
- Khi nhiều điều kiện cùng chặn, dùng thời điểm sớm nhất mà **tất cả** điều kiện cho phép thử lại. Với quota ngày phải tính đúng hạn ngày/cửa sổ, không luôn trả 60/300 giây.
- Giữ mã lỗi nghiệp vụ OTP/recovery hiện có khi chúng chặn; bổ sung metadata chờ, không đổi tất cả thành lỗi sai mật khẩu.
- Không trả tên bucket, danh sách tài khoản hay scope nội bộ. Recovery vẫn giữ nguyên phản hồi trung tính theo mục 6.2.
- DB/store/quá tải không phục vụ được: 503 và mã `AUTH_PROTECTION_UNAVAILABLE`; không giả 401 hoặc chuyển sang limiter bộ nhớ.
- Không bắt và đổi mọi lỗi thành “sai mật khẩu”. Giữ log an toàn và báo lỗi dịch vụ rõ.
- Giữ `Cache-Control:no-store`, Origin và `X-TMT-Session` hiện có; Origin không phải bằng chứng chống bot vì client tự động có thể giả header.

## 9. Frontend và trải nghiệm chờ

Áp dụng cho Login, Register, nhập OTP, đổi mật khẩu hết hạn và Forgot Password:

- Hiển thị “Thử lại sau …” từ mốc server, disable đúng nút đang bị giới hạn; không chặn nút Hủy/Quay lại bằng ngân sách gửi mã.
- Đọc được Retry-After và metadata chuẩn; nếu proxy trả 429/503 không phải JSON, báo tạm thời không khả dụng thay vì coi là đã gửi OTP.
- 429/503 không tự xóa challenge, cookie hoặc phiên hợp lệ của tài khoản khác.
- Refresh/activity bị 429/503 không phải lý do broadcast logout. Nếu access token đã hết hạn mà refresh chưa được phép, tạm chặn request cần auth và báo chờ; không dùng token hết hạn hoặc kết luận session đã bị thu hồi.
- Logout chưa được server xác nhận phải giữ trạng thái chờ/xử lý lại theo coordinator, không báo đã thu hồi phiên giả.
- Countdown hết chỉ cho phép người dùng thử lại; không tự phát lại login, register, gửi mã, verify hoặc confirm reset.
- F5/mở tab khác không vượt giới hạn backend. Có thể lưu mốc chờ không nhạy cảm theo action; không lưu mật khẩu/OTP/proof để phát lại.
- Phân biệt hết lượt, mã sai, challenge hết hạn, xung đột generation và lỗi mạng. Giữ cơ chế đối soát thao tác chưa rõ kết quả hiện có.

## 10. Cấu hình, bảo mật dữ liệu và vận hành

### 10.1. Cấu hình đề xuất

- `AUTH_ABUSE_MODE=observe|enforce`, chỉ có hiệu lực khi cấu hình/schema hợp lệ. Chưa bật mặc định trên môi trường đang dùng.
- `AUTH_ABUSE_HMAC_SECRET`: khóa backend riêng 64 hex, khác JWT/access/OTP/recovery; không dùng biến `VITE_*`.
- Cấu hình trust proxy theo topology đã xác minh; ngưỡng chỉ thêm những biến thực sự cần vận hành, không tạo hàng chục tùy chọn trước khi có nhu cầu.
- Giá trị cấu hình có mặt nhưng sai phải lỗi startup; không âm thầm lấy default hoặc tự tắt enforcement.
- Trong `observe`, các giới hạn đang có vẫn hoạt động. Chỉ quyết định chặn của lớp mới được mô phỏng; không bỏ bảo vệ cũ để lấy số liệu.
- Phân biệt policy quan sát với cầu chì bắt buộc: body/proof, giới hạn đồng thời, giới hạn cardinality và lỗi store luôn được xử lý an toàn; chỉ các ngưỡng hành vi mới như chu kỳ sai/cooldown/ngân sách chính sách được observe. Cần đo riêng số lượt lẽ ra bị chặn, không gửi thêm email chỉ để quan sát.
- Khi chuyển sang enforce, giữ counter đang quan sát; không tạo “giờ miễn phí” vì restart/đổi mode.

### 10.2. Giới hạn dữ liệu

- HMAC có domain separation cho IP/identifier/user/action; HMAC vẫn là dữ liệu có khả năng liên kết, phải giới hạn quyền đọc và thời hạn giữ.
- Bucket/reservation/cooldown hết hạn được dọn theo batch nhỏ; dữ liệu chi tiết đề xuất giữ tối đa 48 giờ, số liệu tổng không định danh giữ 30 ngày.
- Không xóa mutex/cooldown đang được dùng hoặc reset bộ đếm còn hiệu lực khi cleanup.
- Chặn theo IP/ingress trước khi tạo key định danh; admission theo tổng số key mới đề xuất 5.000/giờ và trần 250.000 hàng chi tiết. Đạt trần thì 503 có cảnh báo, không bỏ qua kiểm tra hoặc xóa counter đang sống.
- Xác minh proof trước khi tạo key từ session/challenge/grant; tránh bot tăng cardinality bằng ID ngẫu nhiên.
- Không log mật khẩu, OTP, email/SĐT/IP thô, cookie, hash proof hoặc payload auth. Không gán actor giả vào sự kiện cần user thật.

### 10.3. Quan sát và sự cố

- Chỉ số tổng: request/admitted/429/503 theo action, số lần hash, số gửi reserve/thất bại, p95 độ trễ guard, số hàng và backlog cleanup.
- Không dùng user/IP/identifier HMAC làm label metric không giới hạn.
- Log tổng hợp theo phút hoặc sự kiện chuyển sang cooldown, tránh ghi một log cho từng request bot.
- Store không khả dụng: fail closed với thao tác cần guard; không cấp session/reset/gửi mail qua đường dự phòng thiếu hạn mức.
- Không gộp phục hồi lỗi này thành tắt OTP/trust/recovery/session. Chỉ phục hồi các endpoint khác nếu cơ chế của chúng vẫn xác minh được an toàn.
- Đổi khóa HMAC abuse cần cửa sổ bảo trì hoặc phương án đọc khóa cũ đến hết cửa sổ dài nhất; không đổi key để “xóa lỗi” vì sẽ làm mất liên kết quota. Không xoay key OTP/recovery cùng việc này.

## 11. Các lát triển khai và file dự kiến

Tên file mới là dự kiến; ưu tiên ít file và tái sử dụng, không xây framework rate limit tổng quát.

| Lát | Việc thực hiện | File/phạm vi dự kiến | Điều kiện xong |
|---|---|---|---|
| A | Khảo sát proxy/IP, chốt ngưỡng/NAT và semantics cooldown | Tài liệu deploy, Nginx, cấu hình Express | Sơ đồ có bằng chứng; header giả không đổi IP |
| B | Schema, config, HMAC/IP chuẩn hóa, bộ đếm/reservation/cleanup | Migration mới; `modules/identity/authAbuseConfig.js`, `authAbuseService.js` | SQL nguyên tử, restart/2 backend không tăng quota |
| C | Admission login/register, dummy bcrypt, shared legacy budget, làn trust | Router/service identity, limiter liên quan | Chặn trước bcrypt, không bỏ OTP/trust/cutoff |
| D | OTP/recovery/support endpoints, quota gửi và Retry-After | OTP/recovery services/routes, session routes | Mọi đường gửi/verify được bao phủ, quota tách biệt |
| E | Body/parser và proxy burst cho đúng auth routes | `app.js`, Nginx; Compose chỉ thêm biến cần thiết | 413 trước xử lý nặng; upload/CRM không đổi |
| F | UI 429/503/countdown và trạng thái nhiều tab | Coordinator phiên/recovery, các trang identity | Không auto replay/logout hoặc mất challenge sai |
| G | Integration/browser/proxy/load và vận hành | Test identity/E2E, script harness, docs deploy | Checklist nghiệm thu đạt trước bật enforce |

Lát A và B là tiền đề cho C/D; E cần kết quả A và có thể làm song song sau khi chốt thứ tự middleware. F cần hợp đồng lỗi đã ổn định. G bao phủ toàn bộ, không kết luận từ riêng unit backend.

Không đổi `.env`, chạy migration, bật Redis hoặc recreate container chỉ vì tài liệu này được duyệt về mặt nội dung; việc triển khai và kích hoạt phải là bước được yêu cầu riêng.

## 12. Kế hoạch kiểm thử

### 12.1. Unit

- Email/SĐT alias, khoảng trắng, IPv4-mapped IPv6, IPv6 cùng/khác prefix, IP không hợp lệ và cấu hình sai.
- Lượt đúng ngưỡng/ngưỡng + 1; hết cửa sổ, cooldown không bị request chặn kéo dài, rearm chu kỳ không khóa lại bởi dữ liệu cũ.
- Sai/đúng mật khẩu, tài khoản không có, khóa tài khoản, partial OTP và success đầy đủ; không xóa nhầm ngân sách.
- Reservation success/fail/crash/idempotent finalize; thứ tự khóa ổn định.
- Retry-After theo giờ/ngày/cửa sổ phút và khi nhiều điều kiện chặn.
- Mã lỗi/metadata không tiết lộ user, proof hoặc bucket; lỗi config/store không fail open.

### 12.2. MySQL integration cô lập

- Fixture riêng, không dùng tài khoản thật; migration chạy hai lần và không phá schema cũ.
- Gửi 50 request đồng thời vào ngưỡng 5: không quá 5 lượt được admission để so mật khẩu trong cùng ngân sách; phân biệt pending với lỗi đã chốt.
- Hai backend chung DB, restart một/both backend vẫn giữ quota; kiểm tra cùng khóa HMAC.
- Email và SĐT cùng user, login mới/legacy, nhiều IP cùng tài khoản và nhiều tài khoản cùng IP.
- Trust đúng/sai user, cookie giả/hết hạn/thu hồi/version cũ; ưu tiên không trở thành bypass mật khẩu.
- OTP tự gửi từ login/register và resend dùng chung ngân sách; quota recovery không bị reset hoặc tiêu thụ bởi login OTP.
- Store mất kết nối, lock timeout, callback chốt lỗi, cleanup chạy cùng request, tiến trình chết giữa reserve và finalize.
- Nhập ID ngẫu nhiên/body lỗi không làm tăng hàng không kiểm soát; đạt trần cardinality vẫn không fail open.
- SMTP capture: bị chặn không gửi thư; gửi không rõ kết quả không tự retry/hoàn quota.
- Sau recovery confirm thành công vẫn reset một lần, thu hồi đúng session/trust; lỗi sau commit phải đối soát, không phát lại.

### 12.3. Browser và proxy thật

- Mỗi nút Login/Register/Gửi mã/Gửi lại/Xác minh/Đổi mật khẩu hiển thị đúng countdown và lỗi.
- F5, nhiều tab, đổi tài khoản, response mất, proxy trả HTML 429/503; không mất nháp/challenge hoặc logout nhầm.
- Gửi quá login quota nhưng refresh/activity/logout của phiên hợp lệ vẫn dùng ngân sách riêng.
- Backend + MySQL + SMTP capture thật trong harness; không chỉ dùng API giả lập để kết luận luồng xác thực.
- Chạy qua Nginx tương đương production: method/path variations, header giả, IP hai mạng thử, IPv6 và NAT.
- Body 16 KiB được xử lý theo contract; vượt ngưỡng/chunked/compressed trả 413; Excel/video/BCĐX và webhook CRM giữ hành vi cũ.

### 12.4. Sức tải và tiêu chí đo được

- Bài thử có phép trên môi trường cô lập: 10 request auth/giây trong 60 giây, 50 request burst; không hướng lưu lượng thử vào production.
- Với request hợp lệ được admission, mục tiêu guard mới p95 không quá 50 ms, không tính bcrypt/SMTP; đo riêng trên cấu hình tương đương VPS.
- Đồng thời bcrypt không vượt 2/backend; tổng admission không vượt ngân sách tập trung theo cửa sổ đã định nghĩa.
- Thử 30 người dùng mô phỏng cùng NAT đăng nhập/OTP trong 5 phút để đánh giá giới hạn 20 login/phút và 60 gửi OTP/giờ.
- Theo dõi CPU, event-loop lag, pool DB và cleanup; không có hàng chờ tăng mãi. Nếu chưa đạt, điều chỉnh thiết kế/ngưỡng rồi chạy lại, không chỉ tăng max hoặc bỏ guard.

Chạy suite auth integration hiện có và các test coordinator/recovery liên quan, build frontend; bổ sung selector E2E mới cho chống dò. Không mặc định cần full E2E mọi nghiệp vụ nếu smoke liên quan đều đạt.

## 13. Lộ trình local → production

### Giai đoạn 1 — Chuẩn bị và code

- [x] Duyệt kiến trúc MySQL, semantics ngưỡng và đánh đổi cooldown tài khoản/làn trust.
- [ ] Khảo sát proxy production; chưa rõ thì chỉ triển khai thử local, chưa bật enforcement server.
- [ ] Backup DB/config theo hướng dẫn hiện có, không đưa secret vào Git/artifact công khai.
- [x] Viết migration và các lát B–F, không tự áp dụng lên DB đang dùng.
- [x] Hoàn tất unit + integration + browser/proxy test cô lập, cập nhật Swagger và docs.

### Giai đoạn 2 — Local có kiểm soát

- [ ] Được phép mới áp dụng migration/config local và recreate đúng service cần thiết.
- [ ] Chạy observe trước; giới hạn hiện có không bị tháo bỏ.
- [ ] Bật enforce trên local, test tay bằng tài khoản fixture cho login/OTP/recovery/trust/logout.
- [ ] Xác nhận restart vẫn giữ quota, cleanup và lỗi DB không tạo đường bypass.
- [ ] Không dùng thử tải hoặc cố tình khóa challenge của tài khoản đang làm việc.

### Giai đoạn 3 — Production

- [ ] Đủ bằng chứng IP/proxy/HTTPS/cổng mạng, backup và khả năng vận hành trước khi đổi cấu hình.
- [ ] Deploy backend hiểu schema mới trước khi bật enforcement; giữ bảo vệ cũ trong thời gian chuyển tiếp.
- [ ] Observe 24–48 giờ có người dùng thực; lưu ý khoảng này có thể chưa đại diện giờ cao điểm/NAT.
- [ ] Đối chiếu false positive và benchmark, duyệt lại ngưỡng nếu cần.
- [ ] Bật enforcement có người theo dõi; kiểm tra bằng tài khoản fixture, không brute force tài khoản thật.
- [ ] Theo dõi 429/503, SMTP, độ trễ, hàng DB và dọn dữ liệu trong 48 giờ đầu.

### Rollback

- Không rollback bằng cách tắt session/OTP hoặc mở lại JWT/password-only đã quá cutoff.
- Nếu policy mới gây chặn nhầm: dùng cấu hình sửa đã duyệt hoặc quay lớp mới về observe, **giữ mọi giới hạn cũ** và ghi nhận đây là giảm mức bảo vệ tạm thời. Không cho chế độ observe bỏ qua admission an toàn tài nguyên bắt buộc.
- Nếu store lỗi hoặc chưa có cách bảo vệ tối thiểu an toàn: bảo trì riêng thao tác auth liên quan và sửa tiến tới; không fail open.
- Không xóa bảng/bộ đếm đang sống hoặc phục hồi DB cũ đè dữ liệu nghiệp vụ để gỡ cooldown.
- Không tự động downgrade image không biết chính sách phiên/OTP. Chọn image tương thích schema và chính sách đã bật.

## 14. Definition of Done và giới hạn còn lại

- [ ] Giới hạn theo IP, định danh chuẩn hóa và user có hiệu lực, không né bằng alias/route/restart/song song.
- [ ] Thử sai không đổi trạng thái user, không thu hồi phiên hợp lệ; làn trust không trở thành bypass.
- [ ] Hạn mức gửi/verify OTP và recovery vẫn tách biệt, mọi nguồn gửi đều được kiểm tra.
- [ ] 429 có hạn chờ đúng, 503 không giả lỗi mật khẩu; UI không tự replay hoặc logout nhầm.
- [ ] Store lỗi không cấp phiên/reset/gửi mail qua đường kém bảo vệ hơn.
- [ ] Proxy/IP, NAT, parser nhỏ và các upload/raw body cũ được kiểm tra bằng đường chạy thực.
- [ ] Đạt tiêu chí tải, cleanup, cardinality và quan sát; tài liệu triển khai/khắc phục được cập nhật.
- [ ] Không có thay đổi CAPTCHA hoặc bật dịch vụ/cấu hình ngoài phạm vi đã duyệt.

Không CAPTCHA không đồng nghĩa không có bảo vệ: OTP, trust và các lớp hạn mức vẫn hoạt động. Tuy nhiên đây không phải giải pháp chống DDoS mạng, botnet phân tán lớn, mật khẩu đã lộ kèm cookie/trust bị đánh cắp, hoặc máy người dùng nhiễm mã độc. Các rủi ro này cần lớp biên và các giai đoạn tiếp theo; không hứa xử lý hết trong đợt này.

## 15. Code đã thực hiện và cách kích hoạt có kiểm soát

### 15.1. Phạm vi

- Migration [273](../../database/273-auth-abuse-protection.sql) tạo các bảng `auth_abuse_*`; không thay đổi tài khoản, phiên, challenge hay cấu hình hiện có. Đã chạy lặp trên MySQL tạm, **chưa áp dụng lên DB đang dùng**.
- [Engine](../../backend/src/modules/identity/authAbuseService.js) dùng một khóa điều phối transaction MySQL, reservation trước so mật khẩu, HMAC tách miền và IP IPv6 `/56`. Thời gian mới lưu `BIGINT` mili-giây UTC từ DB để tránh chuyển múi giờ của driver; không thay ngày giờ các bảng cũ.
- Login thường/trusted, account và spraying theo các chu kỳ ở mục 5. Pending chưa chốt được tính vào admission; khi hết chỗ do pending trả **503**, không khẳng định người dùng đã nhập sai. Reservation quá hạn chốt bảo thủ là sai; chốt lặp cùng kết quả không cộng lần nữa.
- Làn trusted chỉ do backend xác minh cookie/grant/user version. Thành công đầy đủ chỉ xóa cặp IP/user **của làn đó**, không xóa quota tài khoản, IP, email hay làn khác. OTP/challenge trung gian không xóa bộ đếm.
- Quota gửi login OTP và recovery tách biệt. Recovery reserve cả yêu cầu giả trước tra tài khoản; worker nhận lại cùng operation/generation không trừ hai lần, vẫn kiểm tra job cũ chưa được reserve. Worker bị chặn đợi tới mốc server, không tự gửi lại SMTP không rõ kết quả.
- Body auth 16 KiB, kể cả sau giải nén; không đổi parser 50 MB, raw body CRM hoặc giới hạn upload của API khác. Quota refresh/activity chỉ tạo sau xác minh proof phiên. Logout/cancel/state có nhóm riêng.
- `observe` giữ limiter cũ và ghi `WOULD_BLOCK`; các cầu chì body, store, cardinality, công việc hash và reserve mail vẫn chặn thật. `enforce` thay limiter cũ cho các action phiên đã nối và login/register legacy, không bỏ bảo vệ endpoint auth khác.
- Pool guard riêng tối đa hai kết nối, không xếp hàng kết nối; khóa chờ hai giây và query timeout ba giây. Tối đa hai công việc mật khẩu đồng thời/backend, 120 lượt/phút toàn hệ thống, làn thường tối đa 100. Bộ đếm là lượt admission/cơ hội, **không đồng nghĩa số hash thực sự đã chạy**.
- Dọn theo batch mỗi phút: chi tiết hết hiệu lực sau hai ngày và metric sau 30 ngày; subject còn hoạt động được giữ. Đây là dọn bất đồng bộ, cần theo dõi backlog, không cam kết xóa vật lý đúng giây thứ 48 giờ.
- UI đọc `Retry-After`/`data.retryAt` cho 429 và 503, chờ theo từng action, giữ trạng thái an toàn và không tự phát lại thao tác ghi. Không thêm CAPTCHA.

### 15.2. Cấu hình — chưa tự bật

Sau backup, kiểm tra migrations 268–272 và được phép áp dụng 273 bằng quy trình migration hiện có. Không dùng `mark-all` thay áp dụng SQL. Backend cần quyền thao tác các bảng mới.

```dotenv
AUTH_ABUSE_MODE=observe
AUTH_ABUSE_HMAC_SECRET=<64-hex-rieng>
AUTH_TRUST_PROXY=[]
```

- Sinh khóa riêng bằng công cụ hiện có, lưu riêng trong `.env` backend; không sao chép khóa JWT/access/OTP/recovery, không đưa khóa vào `VITE_*` hoặc Git.
- `[]` chỉ phù hợp kết nối trực tiếp/local đã kiểm tra. Production bắt buộc khai báo danh sách proxy IP/CIDR đã xác minh; không nhận hop count, `true` hoặc `/0`. Đừng sao chép địa chỉ ví dụ.
- Compose dev đã truyền ba biến; Compose production cũng truyền. Thay env cần recreate **backend liên quan**. Để mode rỗng là trạng thái chưa kích hoạt; khi đã triển khai không dùng tắt mode làm cách xử lý lỗi store.
- Startup kiểm tra schema và pin dấu khóa HMAC trong DB. Hai backend khác khóa hoặc tự đổi khóa sẽ bị từ chối, không âm thầm mất quota. Chưa có cơ chế xoay khóa trực tuyến: cần kế hoạch bảo trì riêng, không sửa `key_tag`/xóa bộ đếm đang sống để vượt kiểm tra.
- Bắt đầu observe, kiểm tra số liệu/NAT rồi mới đổi enforce. Không tắt session/OTP/trust/recovery hoặc xoay các khóa đó cùng việc này.

### 15.3. Hai tầng Nginx — chỉ opt-in sau kiểm tra đường vào

Mặc định [forwarding](../../frontend/nginx-forwarding.conf) vẫn lấy scheme của kết nối trực tiếp, **không tin X-Forwarded-Proto tùy ý**. Production frontend mới copy file này vào image; cần rebuild frontend. Không mount cấu hình Nginx mới vào image cũ thiếu file include.

1. Kiểm kê client/CDN/Tunnel và cổng 8081, bảo đảm đường vào chỉ qua host Nginx đã kiểm soát. Với topology đã khảo sát có thể đặt `WEB_LISTEN=127.0.0.1:8081` sau khi xác nhận không phá client khác; rỗng giữ cách publish cũ bằng `WEB_PORT`. Không đổi firewall/ứng dụng khác.
2. Sao chép [mẫu trusted host](../../docker/nginx/trusted-host-forwarding.conf.example) ra cấu hình vận hành ngoài Git; thay **mọi** `192.0.2.1` bằng peer thật frontend container nhìn thấy. Mẫu chỉ dành cho host Nginx trực tiếp, không tự mở rộng cho CDN/Tunnel. Khai báo đúng `/32` hoặc `/128`, không tin cả mạng chứa container không tin cậy.
3. Đặt `NGINX_EDGE_CONFIG` là đường dẫn tuyệt đối đến bản đã kiểm tra, dùng thêm [override](../../docker-compose.host-proxy.yml):

   ```bash
   docker compose -f docker-compose.simple.yml -f docker-compose.host-proxy.yml config --quiet
   ```

   Chỉ sau duyệt mới rebuild/recreate đúng frontend/backend. **Các lệnh vận hành về sau cũng phải giữ override**; chạy `update.sh`/Compose chỉ với file gốc có thể bỏ mount tùy chọn. Nếu dùng lâu dài, tích hợp danh sách Compose vào quy trình deploy trước khi kích hoạt.
4. `AUTH_TRUST_PROXY` của Express là peer frontend backend thực sự thấy, không phải tự động bằng peer host ở bước 2. Cấu hình `/32` cần kiểm tra lại nếu container/network đổi IP khi recreate.
5. Ở host Nginx: [zone](../../docker/nginx/auth-edge-http.conf.example) nằm trong context `http`; [location](../../docker/nginx/auth-edge-location.conf.example) nằm trong server **HTTPS của dự án**. Kiểm tra xung đột regex/location và cổng upstream trước khi ghép. Header từ edge ghi đè XFF bằng IP đã xác minh; nếu có CDN cần thiết kế real-IP riêng trước.
6. Chạy `nginx -t`, backup và reload đúng host Nginx sau khi được phép; xác minh header giả không đổi danh tính IP, HTTPS đến backend vẫn đúng, refresh/logout không bị hạn mức login làm nghẽn. Không áp dụng snippet vào Nginx container khác hoặc vhost ứng dụng khác.

Mẫu edge chỉ hạn chế burst login/register (10 request/giây, burst 20), không phủ cùng quota lên refresh/activity/logout. Backend vẫn là nguồn quyết định ngân sách tập trung.

### 15.4. Kiểm thử đã chạy

```powershell
node --test backend\tests\authAbuse.test.js backend\tests\passwordRecoveryConfig.test.js backend\tests\emailOtpConfig.test.js frontend\src\features\identity\sessionCoordinator.test.js frontend\src\features\identity\recoveryCoordinator.test.js frontend\src\features\identity\sessionRequest.test.js
$env:RUN_PASSWORD_RECOVERY_BROWSER_TEST='1'
npm --prefix backend run test:auth:integration
$env:RUN_AUTH_PROXY_INTEGRATION_TESTS='1'
node --test backend\tests\authAbuseProxy.test.js
npm --prefix frontend run build
```

- 40 unit tests đạt; suite MySQL tạm và migration 269–273 chạy lặp đạt. Fixture kiểm tra hai engine chung DB, burst 50 vào ngưỡng 5, alias, cooldown không kéo dài/rearm, reservation quá hạn/chốt lặp, spraying, trusted grant/thu hồi, quota mail, cardinality và bộ đếm hàng.
- Trình duyệt thật + backend/MySQL tạm: hiển thị chờ login do quota thực, sau đó khôi phục bằng mail capture, OTP và reset thực tế trong fixture. Mail capture thay hàm SMTP, **không gửi email ra ngoài và không chứng minh độ tin cậy SMTP thực**.
- Ngân sách 100/120 và tối đa hai công việc đồng thời được kiểm tra. Guard store tuần tự p95 đo được **24,7 ms** trong lượt kiểm thử local cuối; đây không phải benchmark 10 request/giây trong 60 giây hoặc bảo đảm p95 production.
- Nginx test dùng ba container và network tạm: mặc định không tin scheme header; opt-in đúng peer giữ IP/scheme qua hai proxy, bỏ header giả, 413 auth/giữ body nghiệp vụ, burst 429 không chặn logout. HTTPS được mô phỏng bằng header từ edge fixture, **chưa phải nghiệm thu TLS/CDN/VPS thực**. Cần image `nginx:alpine` sẵn có.
- 16 browser tests UI giả lập API đạt: `FE-auth-rate-limit`, `FE-session-otp`, `FE-password-recovery-session`, chạy với Vite loopback riêng và `E2E_BASE_URL`; kiểm tra HTML 429/503, nhiều tab/F5, hết chờ không phát lại và giữ challenge.
- Frontend build và Compose `config --quiet` đạt. Helper, DB, container/network fixture được dọn; không migration/recreate container ứng dụng hiện tại.

**Chưa nghiệm thu:** tải 60 giây, 30 người dùng cùng NAT trong 5 phút, nhiều tiến trình backend thực, IPv6/TLS/CDN và đường vào VPS thật, observe 24–48 giờ, backlog cleanup ở sức tải production. Counter dùng SQL chung đã kiểm tra qua hai engine/kết nối và khởi tạo lại; không đánh đồng với đã chạy hai backend production.

### 15.5. Theo dõi và xử lý

- Xem tổng `attempts` theo `hour_ms/action/outcome` trong `auth_abuse_metrics`; không xuất HMAC subject làm nhãn hoặc log. `ADMITTED`/`VALID` không tự chứng minh session đã phát hành hay mail đã đến.
- Theo dõi `auth_abuse_control.detail_rows`, `new_subjects`, reservation `PENDING` quá hạn, hàng đã quá hạn dọn và log `STORE_UNAVAILABLE`/`PROTECTION_UNAVAILABLE`. API lỗi chỉ có mã chung và hạn thử lại, không lộ bucket/định danh.
- Metrics hiện tại chưa có dashboard/p95 runtime, số lỗi store không ghi được vào DB khi chính store mất kết nối; cần giám sát HTTP 429/503, DB và log tổng hợp bên ngoài. Không xem sự vắng mặt của metric DB là không có lỗi.
- Khi 503: kiểm tra kết nối/quyền/schema/khóa thống nhất/pool/cardinality và backlog, sửa tiến tới. Không tăng vô hạn pool, xóa bộ đếm hoặc fallback bộ nhớ. Khi chặn nhầm policy, có thể về observe có giám sát nhưng vẫn giữ cầu chì và các limiter cũ.

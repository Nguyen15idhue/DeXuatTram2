# Kế hoạch OTP email và trình duyệt tin cậy

## 1. Trạng thái và phạm vi

Đây là kế hoạch để duyệt trước khi viết code, không phải tính năng đã bật.

**Cập nhật 08/12/2026:** đã chốt thử thủ công trên Docker local/DB hiện tại, chỉ yêu cầu OTP khi browser chưa tin cậy, không cần cổng mở khóa local hoặc DB `auth_session_test_*`. Mục 10 là kế hoạch thực hiện local mới nhất, thay thế yêu cầu chỉ chạy local cô lập ở lộ trình ban đầu. Các harness cô lập vẫn được dùng để kiểm thử tự động an toàn.

Đã có access token 15 phút trong bộ nhớ, refresh cookie HttpOnly/rotation, phiên MySQL, thu hồi, chính sách mật khẩu, chuyển tiếp JWT cũ và quản lý phiên SUPER_ADMIN. SMTP Nodemailer đã có adapter TLS và kiểm thử bằng transport giả; runtime local đang bật mail và cấu hình qua kiểm tra hợp lệ, nhưng chưa kết nối SMTP hoặc kiểm chứng việc giao email thật trong đợt nghiệm thu này.

Mục tiêu tiếp theo:

1. Đúng mật khẩu nhưng trình duyệt chưa tin cậy phải xác thực email trước khi được cấp phiên.
2. Cho phép người dùng chủ động tin cậy trình duyệt để giảm số lần nhập OTP.
3. Có thể thu hồi tin cậy, không làm mất cơ chế thu hồi phiên hiện tại.
4. Triển khai theo từng nhóm tài khoản, có bằng chứng nghiệm thu trước khi mở rộng.

**Chưa làm:** giới hạn một máy tính + một điện thoại, fingerprint, lưu IP/User-Agent, passkey, SMS, khôi phục mật khẩu tự phục vụ hoặc gửi email tới người nhận chưa đồng ý.

“Trình duyệt tin cậy” là một browser profile giữ cookie bí mật, không chứng minh thiết bị vật lý. Profile khác, chế độ riêng tư hoặc xóa cookie có thể yêu cầu OTP mới. Cookie bị đánh cắp vẫn là rủi ro; OTP email không chống phishing và không được quảng bá là MFA chống phishing hoặc đạt chuẩn bảo đảm cao.

Thiết kế, trạng thái triển khai và hướng dẫn bật bước tiếp theo: [Quên và khôi phục mật khẩu](./Ke_hoach_quen_va_khoi_phuc_mat_khau.md). Recovery dùng challenge/key riêng, không thay đổi hoặc bỏ qua policy OTP hiện có; việc bật trên DB đang dùng được thực hiện riêng sau nghiệm thu.

## 2. Bằng chứng nghiệm thu nền tảng

| Phần | Bằng chứng | Giới hạn |
|---|---|---|
| Đăng nhập, refresh, nhiều tab, quản lý phiên | `FE-session-deployment`, `FE-session-management` đã đạt trên Docker local ở bước trước | Gần hết hạn được giả lập bằng đồng hồ browser riêng, không đổi đồng hồ máy |
| DOCX/Excel | `FE-session-local-acceptance`: upload thật, Excel hiện giá trị fixture; DOCX chuyển PDF bằng LibreOffice và hiện canvas; download API khớp toàn bộ bytes | Chỉ tài khoản/tệp giả; trang `/xem-tep/:id` là trang xem, không có nút download |
| Quyền tệp | Tài khoản khác bị chặn trên giao diện; không gửi token trong URL; access token không nằm trong Local Storage | Không đại diện mọi loại quan hệ file trong BCĐX/ON trạm |
| Đổi mật khẩu cá nhân | Giao diện thật trên Docker: đổi thành công, tab khác về đăng nhập, access cũ 401, đăng nhập lại được | Chỉ tài khoản giả được test tự tạo |
| PDF nhiều trang và ZIP | MySQL + backend + Vite + SessionAuthProvider thật trong harness cô lập: PDF 3 trang >64 KiB, nhiều request Range, cuộn tới trang 3; tải ZIP qua FileListPopup và so bytes từng entry | Harness không phải toàn bộ ứng dụng; không chứng minh mọi endpoint xuất báo cáo |
| Khóa/reset/quá hạn, race, JWT cũ | Suite MySQL cô lập đạt; browser harness đổi mật khẩu hết hạn và đổi tài khoản, chặn ảnh đã cache của tài khoản trước | Không thay ngày/chính sách hoặc khóa tài khoản thật |
| SMTP/Redis | 3 test `securityInfrastructure.test.js` đạt, gồm cấu hình, TLS và lỗi gửi | Không kết nối/gửi thư thật; không xác nhận giao mail hoặc Redis đang hoạt động |

Hai test Docker bổ sung và integration có cả hai cờ browser đã đạt. Fixture tài khoản và tệp của lượt Docker được dọn; không tạo Lead/đề xuất/ON trạm, không chạy đồng bộ Sheet. Không cần rebuild Docker vì lần bổ sung này chỉ đổi test/harness và tài liệu.

**Chưa thể đánh dấu nghiệm thu toàn bộ:** bản đồ/đề xuất/Lead/ON trạm theo ma trận role, mọi kiểu xuất Excel/ZIP nghiệp vụ, màn hình quản lý phiên trên mobile và lỗi mạng/ghi chưa rõ kết quả của từng form thực tế. Các ca thay đổi nghiệp vụ phải dùng môi trường riêng có dữ liệu giả và tắt tích hợp ra ngoài, không tạo fixture nghiệp vụ trên DB đang dùng vì có trigger/worker đồng bộ.

Có thể duyệt/chuẩn bị OTP song song, nhưng chưa bật bắt buộc cho toàn bộ người dùng khi các cửa nghiệm thu này chưa hoàn tất. Checklist và lệnh chạy lại ở [hướng dẫn deploy, mục 1.3](./Huong_dan_deploy_va_cap_nhat_VPS.md#13-quản-lý-phiên-và-kế-hoạch-nghiệm-thu-local).

## 3. Chính sách đề xuất — cần duyệt trước triển khai

| Quy tắc | Mặc định đề xuất |
|---|---|
| OTP | 6 chữ số, sinh bằng CSPRNG, hết hạn sau 5 phút |
| Sai mã | Tối đa 5 lần/challenge, cộng dồn qua các lần gửi lại |
| Gửi lại | Chờ ít nhất 60 giây; mã cũ vô hiệu khi bắt đầu lượt gửi mới |
| Ngân sách gửi | 5 lần/giờ và 10 lần/ngày/tài khoản; lượt SMTP lỗi cũng tiêu ngân sách để chống spam |
| Ngân sách sai mã | 20 lần/giờ/tài khoản trên mọi challenge, không reset khi tạo challenge mới |
| Tin cậy | Checkbox mặc định tắt, tối đa 30 ngày tuyệt đối từ lần xác thực; không trượt hạn theo polling/tương tác |
| Nhiều tài khoản cùng browser | Mỗi tài khoản có grant tin cậy riêng, không kế thừa grant của người khác |
| Đăng xuất | Thu hồi phiên, mặc định giữ tin cậy; có thao tác riêng “Quên trình duyệt này” |
| Đăng xuất tất cả | Giữ cơ chế tăng `token_version` hiện tại, vì vậy cũng vô hiệu grant tin cậy gắn phiên bản cũ; khi thêm trust phải cảnh báo rõ hậu quả này |
| Thay đổi nhạy cảm | Đổi/reset mật khẩu, khóa/mở khóa, đổi email hoặc thu hồi tin cậy làm mất hiệu lực các grant liên quan |
| Email thiếu/chưa xác minh | Không coi email có sẵn là đã xác minh; không tự bỏ qua OTP |
| Nhóm đầu tiên | Các tài khoản giả được chỉ định; sau đó nhóm thử có ít nhất hai SUPER_ADMIN có thể hỗ trợ lẫn nhau |

Các ngưỡng là đề xuất, chưa phải cấu hình được triển khai. Giới hạn IP đăng nhập hiện có vẫn được giữ; phải đo NAT/proxy trước staging, không tăng/giảm tùy tiện để test vượt giới hạn.

## 4. Luồng xác thực

### 4.1 Đăng nhập

1. Giữ Origin chính xác, `X-TMT-Session: 1`, HTTPS, response `no-store` và kiểm tra input/rate limit hiện tại.
2. Kiểm tra mật khẩu, tài khoản ACTIVE và chính sách áp dụng. Sai mật khẩu không gửi OTP; không lộ email tồn tại trong thông báo trước xác thực.
3. Với tài khoản đã áp dụng OTP, kiểm tra cookie chứng thực browser và grant **đúng tài khoản**, phiên bản email/token, hạn tuyệt đối, trạng thái thu hồi.
4. Nếu grant hợp lệ và mật khẩu chưa hết hạn, tạo phiên như hiện tại. Nếu không, chỉ tạo challenge giới hạn, không cấp access/refresh/session nghiệp vụ.
5. Trả `OTP_REQUIRED`, challenge ID ngẫu nhiên và email đã che; secret của challenge nằm trong cookie HttpOnly riêng. Đổi sang màn hình nhập mã, vẫn giữ lựa chọn ghi nhớ ban đầu.
6. Xác minh đúng mã dưới khóa hàng; đọc lại tài khoản, email/version và trạng thái. Consume challenge và tạo phiên trong **cùng transaction**; hai request song song chỉ một request thành công.
7. Chỉ khi hoàn tất đăng nhập và người dùng đã chọn tin cậy mới tạo grant/cookie browser. Nếu lỗi tạo phiên thì rollback cả consume/grant; không trả thành công.

OTP không được dùng như bearer token cho API nghiệp vụ. Session thông thường vẫn giữ access token 15 phút và hạn 7/30 ngày; tin cậy browser không tự gia hạn phiên.

### 4.2 Mật khẩu hết hạn và thay đổi thông tin

- Với tài khoản bắt buộc OTP, không để endpoint đổi mật khẩu hết hạn hiện tại trở thành đường bỏ qua OTP. Xác thực email trước khi cấp chứng thực đổi mật khẩu giới hạn, kể cả browser từng tin cậy.
- Chứng thực đổi mật khẩu dùng một lần, gắn account/email/token version và mục đích; không cấp quyền nghiệp vụ.
- Đổi xong vẫn phải đăng nhập lại. Đề xuất chưa tạo tin cậy ở bước đổi mật khẩu; đăng nhập mới có thể cần OTP mới. UX này cần duyệt trước khi code.
- Giữ kiểm tra mật khẩu hiện tại khi tự đổi; reset bởi quản trị viên không chứng minh người dùng sở hữu email và không được tự tạo tin cậy.
- Đổi email phải xác thực gần đây, xác minh email mới và thu hồi phiên/grant cũ. Không cho đường PUT hồ sơ, import hoặc admin edit tự đánh dấu email mới là đã xác minh.

### 4.3 Khởi tạo email và hỗ trợ mất quyền truy cập

- Không backfill `email_verified_at` chỉ vì DB đang có email.
- Trong nhóm áp dụng, email hiện có được xác minh bằng mã gửi đúng địa chỉ đã đăng ký. Không cho nhập một email thay thế ngay trong bước OTP.
- Tài khoản không nhận được thư/thiếu email chuyển quy trình hỗ trợ kiểm tra danh tính ngoài hệ thống; chưa có cơ chế tự phục vụ bỏ qua OTP.
- Cần đối soát email trước khi mở rộng nhóm. Đặc biệt, chặn dùng một phiên cũ để đổi email rồi tự xác minh nhằm bỏ qua đợt áp dụng.
- Quy trình khôi phục email chỉ cấp cho người có quyền quản lý đúng tài khoản, bắt buộc lý do, phiên bản và log; không tự xác minh thay. Với SUPER_ADMIN phải có quản trị viên đủ quyền khác/quy trình vận hành được phê duyệt.
- Không thêm mã OTP cố định, “master OTP”, endpoint bypass hoặc tự tắt OTP khi SMTP lỗi. Quy trình khẩn cấp phải được phê duyệt riêng trước rollout.

## 5. Thiết kế dữ liệu và trách nhiệm

Giữ trong module identity hiện có; dùng lại transaction/lock, session service, password policy và SMTP adapter. Không chuyển cả kiến trúc hoặc nhân bản logic xác thực.

Migrations tiến tới, idempotent, chọn số trống sau khi kiểm tra database tại thời điểm triển khai; **chưa tạo/chạy migration trong kế hoạch này**:

| Thành phần | Dữ liệu/invariant cần có |
|---|---|
| `users` | `email_verified_at`, `email_version`; đổi email xóa xác minh và tăng phiên bản bảo mật. Mọi đường ghi, kể cả import/SQL được hỗ trợ, phải tuân theo |
| `auth_login_challenges` | ID/secret hash, user, mục đích, email/token version, HMAC của OTP, generation, số sai, trạng thái gửi/consume, thời hạn và thời điểm gửi |
| Ngân sách tài khoản trong MySQL | Counter/bucket có thời hạn cho gửi và sai mã; khóa/cập nhật nguyên tử. Không chỉ dựa RAM hoặc Redis không persistence |
| `auth_browser_keys` | ID và hash secret ngẫu nhiên của browser profile, ngày tạo/thu hồi; không lưu secret gốc, IP hoặc fingerprint |
| `auth_browser_trust` | Grant theo `(user_id, browser_key_id)`, phiên bản email/token, ngày xác minh/hết hạn/thu hồi; nhiều tài khoản không dùng chung grant |
| `auth_sessions` | Liên kết browser nullable, phương thức xác thực và mốc OTP; dữ liệu trước rollout được phân biệt rõ, không tự coi là đã qua OTP |
| Chính sách áp dụng | Mốc OTP bắt buộc theo tài khoản/nhóm đã áp dụng, lưu DB; restart hoặc tắt cờ không âm thầm bỏ yêu cầu |
| Nhật ký bảo mật | Actor/target ID, action, outcome, reason enum và thời gian UTC; không OTP, email đầy đủ, password, cookie, hash hoặc payload SMTP |

Hai bảng browser tách secret chứng thực profile khỏi grant của từng tài khoản. Chưa có loại máy tính/điện thoại hoặc số slot thiết bị.

Các invariant:

- OTP 6 chữ số không lưu bằng SHA đơn thuần: HMAC với `OTP_HMAC_SECRET` riêng, bind challenge/user/mục đích/generation/email version. Secret riêng không dùng lại JWT/access secret, không đưa vào frontend.
- Secret ngẫu nhiên entropy cao của challenge/browser chỉ lưu hash; so sánh constant-time bằng helper phù hợp.
- Một thứ tự khóa thống nhất: user → challenge/grant → session. Kiểm tra lại ACTIVE, version và expiry bằng giờ DB trong transaction.
- Sai OTP phải commit counter kể cả khi trả lỗi; không rollback mất số lần sai. Các giới hạn áp dụng qua resend, challenge mới và restart.
- Giữ nguyên trigger/invariant bảo mật hiện có. Nếu cần bảo vệ đổi email ở DB, dùng migration mới và test cùng trigger 269, không sửa file migration lịch sử.
- Dọn theo lô challenge/bucket hết hạn; chính sách giữ log đề xuất 90 ngày và giữ grant thêm 30 ngày sau hết hạn cần được duyệt trước vì liên quan quyền riêng tư/vận hành.

## 6. Gửi email, cookie và lỗi

### Gửi thư

Tái dùng `integrations/mail/smtp.js`, không thêm provider hoặc gửi từ browser.

1. Transaction ngắn đặt challenge/generation sang `PENDING_SEND`, giữ ngân sách và khóa gửi logic.
2. Commit rồi mới gọi SMTP; không giữ khóa DB trong lúc chờ mạng.
3. Chỉ chuyển đúng generation sang `READY` sau khi SMTP chấp nhận. Sai generation/phiên bản trả xung đột; không kích hoạt mã cũ.
4. SMTP lỗi, timeout hoặc DB lỗi sau gửi phải báo rõ, không cấp phiên và không báo “đã giao tới hộp thư”. Timeout có thể đã gửi thư; mã chưa READY vẫn không dùng được.
5. Không tự retry gửi mù khi kết quả không rõ. Người dùng gửi lại sau cooldown; mã cũ đã mất hiệu lực, số sai không reset.

OTP chỉ nằm tạm trong bộ nhớ lúc tạo email; không lưu plaintext trong outbox/log/test artifact. Crash trong lúc gửi không tự khôi phục mã; cần một lượt gửi mới. Chưa thêm mail queue trong lát triển khai đầu.

### Cookie

- Production: cookie challenge/browser dùng `__Host-` prefix, HttpOnly, Secure, SameSite Strict, Path `/`, không Domain. Refresh cookie hiện tại giữ path/rotation của nó.
- HTTP loopback dùng tên local riêng, chỉ với opt-in local rõ ràng; không làm yếu cookie production để chạy thử.
- Challenge ID không chứa email. Cookie browser không nằm trong URL/Local Storage; không coi User-Agent là bằng chứng.
- Thu hồi grant được kiểm tra lại trong DB. Grant mất cookie không tự phục hồi từ tên trình duyệt, access token cũ hoặc fingerprint.

## 7. API và giao diện dự kiến

Giữ response envelope hiện tại, bổ sung Swagger khi triển khai.

| API dự kiến | Trách nhiệm |
|---|---|
| `POST /api/auth/session/login` | Đúng mật khẩu: tạo phiên hoặc trả `OTP_REQUIRED`, chưa có token khi chờ OTP |
| `POST /api/auth/session/otp/verify` | Challenge cookie + ID + generation + mã + lựa chọn tin cậy; một lần, không tự retry |
| `POST /api/auth/session/otp/resend` | Cùng challenge cookie, kiểm tra cooldown/budget/version, trả generation mới |
| `POST /api/auth/session/otp/cancel` | Hủy challenge đúng browser/flow, không tác động tài khoản khác |
| API xác minh/đổi email | Chứng thực giới hạn theo mục đích; không sửa email qua endpoint OTP login |
| `GET /api/auth/trusted-browsers` | Người dùng xem grant của chính mình, không trả secret/hash |
| `POST /api/auth/trusted-browsers/:id/revoke` | Thu hồi đúng grant và các phiên liên kết trong transaction; lý do/cảnh báo tự đăng xuất |
| API quản trị trust | Chỉ SUPER_ADMIN xem/thu hồi toàn hệ thống, optimistic concurrency; không mở cho ADMIN chỉ vì có quyền quản lý user |

Giao diện:

- Login có trạng thái `password → otp → signed_in` hoặc `password_change_required`; không lưu password/OTP sau khi rời bước.
- Email che, đếm hạn/cooldown lấy từ server, nút gửi lại và quay lại; lỗi mã sai/hết hạn/quá lượt/SMTP/mạng rõ ràng.
- Không tự gửi lại verify hoặc resend sau lỗi mạng; nếu đã tạo phiên nhưng response mất, dùng cơ chế khôi phục phiên đúng tài khoản thay vì tạo thêm phiên.
- Profile có danh sách “Trình duyệt tin cậy”, dấu browser hiện tại và xác nhận quên. Không gọi đây là danh sách thiết bị vật lý/đang online.
- Quản lý phiên giữ quyền SUPER_ADMIN, thêm phương thức đăng nhập và liên kết browser khi có dữ liệu. Thao tác thu hồi tin cậy phân biệt với thu hồi phiên.
- Hai tab cùng challenge: chỉ một verify thắng; tab còn lại không reset phiên của tài khoản vừa đăng nhập. Giữ Web Locks và kiểm tra expected identity hiện tại.

## 8. Các lát triển khai và cửa nghiệm thu

| Lát | Đầu ra | Điều kiện qua bước |
|---|---|---|
| A. Chốt chính sách | Duyệt mục 3, bootstrap/hỗ trợ mất email, ai thuộc nhóm thử | Có ít nhất hai quản trị viên hỗ trợ được nhau; đối soát email; chưa gửi mail thật |
| B. Schema và OTP backend, mặc định tắt | Migration, HMAC/counter/state machine, transaction, SMTP giả, Swagger | Unit + MySQL race/expiry/resend/restart đạt; thiếu key/schema phải fail rõ khi bật |
| C. Frontend và OTP local cô lập | Màn hình OTP, hết hạn mật khẩu, đổi email và coordinator | Browser thật với mail sink local; không truy cập Internet, không dùng dữ liệu thật |
| D. Tin cậy browser, chưa giới hạn thiết bị | Cookie/grant, Profile, SUPER_ADMIN revoke | Test nhiều profile/tài khoản, mất cookie, expiry, revoke và thay đổi bảo mật |
| E. Mail thật có đồng ý | Kiểm tra TLS, địa chỉ nhận thử, Inbox/Spam, độ trễ và ngân sách | Gửi tới người nhận đã đồng ý; không coi SMTP accepted là delivered |
| F. Staging HTTPS và nhóm nhỏ | Proxy/cookie/cutoff, giám sát, diễn tập lỗi/khôi phục | Các luồng nghiệp vụ cần dùng đạt; đăng nhập legacy không thể bypass |
| G. Production có kiểm soát | Mở rộng nhóm sau quan sát | Chưa bật giới hạn thiết bị. Thiết kế slot máy tính/điện thoại là kế hoạch riêng |

Các cờ **đề xuất, chưa tồn tại**: `AUTH_EMAIL_OTP_ENABLED`, `AUTH_BROWSER_TRUST_ENABLED` và danh sách ID thử được quản lý phía server. Cờ chỉ kích hoạt triển khai/cohort, không thay thế chính sách bảo mật lưu DB. Không thêm cờ frontend cho phép bỏ qua OTP.

Khi bắt buộc OTP cho một nhóm:

- Lưu mốc áp dụng, tăng token version và thu hồi phiên cũ trong transaction theo lô có kiểm tra phiên bản.
- Login/register legacy không được cấp JWT mới cho nhóm này; các nhánh session register, expired-password và refresh cũng phải tuân thủ. Chặn JWT cũ chỉ bằng cutoff chung là chưa đủ.
- Registration chỉ tạo tài khoản/challenge phù hợp chính sách, không cấp session trước xác minh. Admin tạo/import user không tự xác minh email.
- Mất SMTP sau khi bật: phiên đã hợp lệ tiếp tục theo chính sách; đăng nhập cần OTP thất bại rõ ràng. Không tự rơi về password-only.
- Rollback ưu tiên bản tương thích vẫn enforce OTP và sửa mail/config. Tắt cờ hoặc chạy bản cũ không hiểu chính sách **không** là rollback an toàn.
- Nếu cờ tắt nhưng DB vẫn yêu cầu OTP, bản mới phải fail rõ thay vì cấp phiên password-only; kiểm thử nhánh cấu hình lệch này trước rollout.
- Sao lưu/test restore trên DB riêng trước migration; giữ schema mới khi rollback code tương thích. Không chạy `update.sh` trên VPS chỉ để thử kế hoạch này.

## 9. Kiểm thử bắt buộc trước bật thật

1. Sai mật khẩu không tạo challenge/gửi mail; tài khoản khóa hoặc email/version thay giữa bước không nhận session.
2. OTP đúng/sai/hết hạn/replay, cookie thiếu hoặc khác browser, mục đích khác, generation cũ và request song song.
3. Resend hai tab, sai mã không mất counter do rollback, nhiều challenge không lách ngân sách; restart không reset ngân sách.
4. SMTP reject/timeout/accepted nhưng finalize DB thất bại; không lộ mã, không báo thành công, không fallback.
5. Crash sau consume/create session nhưng trước response; khôi phục đúng session, không xác minh lại hoặc tạo phiên trùng.
6. Browser trust đúng tài khoản, không tự gia hạn 30 ngày, grant hết hạn/thu hồi; xóa cookie và private profile phải OTP lại.
7. Đổi/reset mật khẩu, khóa/mở khóa, đổi email qua mọi đường ghi làm mất trust; không dùng session legacy/bootstrap để chiếm email.
8. Đổi mật khẩu hết hạn không bypass OTP; challenge đổi mật khẩu không truy cập API thường.
9. Thu hồi trust và phiên dưới race với login/refresh; user chỉ tự quản lý grant, SUPER_ADMIN quản lý mọi người, role khác bị chặn đúng phạm vi.
10. Reload, nhiều tab, chuyển tài khoản, offline, timeout, mobile và không lưu token/OTP/password trong storage/URL/trace.
11. HTTPS proxy đúng Origin, cookie `__Host-` thực sự được trình duyệt chấp nhận; HTTP ngoài loopback bị từ chối.
12. Nghiệp vụ đang dùng vẫn chạy: bản đồ, proposal theo scope, Lead, ON trạm, upload/preview/download và các kiểu xuất Excel/ZIP; tích hợp ngoài chỉ bật sau khi kiểm tra dữ liệu/chia sẻ.

**Bước kế tiếp sau khi duyệt:** thực hiện theo mục 10 để đưa OTP và gửi email thật lên Docker local đang dùng. Vẫn dùng DB/harness riêng cho kiểm thử tự động phá trạng thái; chưa triển khai production.

## 10. Kế hoạch thực hiện trên Docker local đang dùng

### 10.1 Các quyết định đã chốt

- Dùng `http://localhost:5173`, backend/MySQL Docker hiện có và DB đang dùng; không yêu cầu đổi tên DB.
- Chỉ yêu cầu OTP sau khi nhập đúng mật khẩu và browser chưa được tin cậy cho **chính tài khoản đó**.
- Không cần `AUTH_SESSION_LOCAL_TEST`, `VITE_LOCAL_SESSION_TEST`, `VITE_LOCAL_SESSION_MANUAL`, browser harness hoặc một danh sách ID mở khóa mới được sử dụng giao diện.
- Giữ chế độ phiên thông thường `AUTH_SESSION_ENABLED=true`; không bỏ kiểm tra Origin, token, cookie hoặc các bí mật bảo mật.
- Dùng SMTP đã cấu hình để gửi email thật khi thực hiện đăng nhập trên local. Test tự động không gửi hàng loạt tới hộp thư thật.
- Chưa giới hạn số máy tính/điện thoại. Việc không có cookie tin cậy dẫn tới OTP, không tự khóa tài khoản.

Hai cờ tính năng OTP/trust được đề xuất ở mục 8 là cấu hình triển khai thông thường và sẽ được cấu hình sẵn khi đưa tính năng lên local; không phải cổng “local test” cần mở thêm. Mặc định tắt ở môi trường chưa triển khai để tránh một lần cập nhật code tự thay chính sách production.

### 10.2 Hiện trạng cấu hình đã kiểm tra

Chỉ đọc trạng thái, không in giá trị bí mật và không sửa `.env`:

| Cấu hình | Hiện tại | Việc cần làm khi triển khai |
|---|---|---|
| `AUTH_SESSION_ENABLED` | `true` | Giữ nguyên |
| `AUTH_SESSION_LOCAL_TEST` | `false` | Giữ nguyên |
| `VITE_LOCAL_SESSION_TEST` / `VITE_LOCAL_SESSION_MANUAL` | `false` | Giữ nguyên |
| `AUTH_SESSION_ORIGIN` | Khớp `http://localhost:5173` | Dùng nhất quán, không đổi sang `127.0.0.1` giữa chừng |
| `AUTH_SESSION_ALLOW_HTTP_LOCAL` | `true` | Giữ cho HTTP loopback; không áp dụng HTTP ngoài loopback |
| `MAIL_ENABLED` / `SMTP_SECURE` | `true` | Giữ; kiểm tra kết nối/giao thư thực tế ở bước triển khai |
| SMTP | Cấu hình qua validation hiện có | Chưa chứng minh Gmail/SMTP chấp nhận kết nối hoặc thư tới Inbox |
| `OTP_HMAC_SECRET` | Chưa có | Sinh ngẫu nhiên 32 bytes, lưu 64 hex, khác JWT/access secret; không in ra terminal |
| Cờ tính năng OTP/trust | Chưa triển khai | Bổ sung và bật sẵn trong cấu hình local lúc bàn giao |

`OTP_HMAC_SECRET` dùng bảo vệ mã OTP lưu trong DB, không phải “key mở khóa local”. Helper chỉ sinh khi thiếu, không xoay/ghi đè secret hiện có mỗi lần chạy. Sai/thiếu secret khi bật OTP phải báo lỗi cấu hình rõ, không rơi về password-only.

### 10.3 Trình tự công việc

| Bước | Thực hiện | Đầu ra/điều kiện hoàn thành |
|---|---|---|
| 1. Chuẩn bị và sao lưu | Xác minh đúng DB/container/origin, backup local, kiểm tra migration đã áp dụng và email tài khoản định dùng | Không đổi mật khẩu/email tài khoản thật để phục vụ test; chốt cửa sổ chuyển đổi nếu cần đăng xuất lại |
| 2. Schema | Viết migration mới cho challenge/counter, browser key/trust, email version/verification, metadata phiên và chính sách OTP | Chạy lặp được, không sửa migration 268–270; test trên MySQL riêng trước khi áp dụng có kiểm soát lên local |
| 3. Backend OTP | Bổ sung service và endpoint verify/resend/cancel trong identity; reuse password/session/SMTP helper | Đúng mật khẩu mới gửi; chưa qua OTP không nhận access/refresh; consume và tạo phiên nguyên tử |
| 4. Gửi mail | Tạo template tiếng Việt, tích hợp adapter hiện có, timeout/cooldown/budget và lỗi gửi | Mail có mã, hạn 5 phút, cảnh báo không chia sẻ; không có password/token hoặc link tự đăng nhập |
| 5. Tin cậy browser | Cookie local HttpOnly/SameSite Strict, grant đúng user và version, hết hạn 30 ngày | Đăng nhập lại cùng browser đã tin cậy không gửi OTP; private profile/browser khác phải OTP |
| 6. Các đường xác thực còn lại | Gắn policy cho login/register cũ/mới, refresh, mật khẩu hết hạn, đổi/reset mật khẩu, khóa/mở khóa và đổi email | Không có đường lấy phiên/JWT mới chỉ bằng mật khẩu khi policy OTP đã áp dụng |
| 7. Giao diện | Login thêm bước OTP, resend/countdown, checkbox tin cậy, lỗi mạng/gửi thư; nối coordinator | Không giữ password/OTP trong storage; F5 có thể khôi phục challenge bằng cookie + metadata an toàn hoặc yêu cầu bắt đầu lại rõ ràng |
| 8. Quản lý trust | Profile xem/quên browser của mình; SUPER_ADMIN xem/thu hồi theo quyền quản lý hiện có | Thu hồi browser chặn grant và phiên liên kết; không mở quyền quản trị trust cho ADMIN |
| 9. Cấu hình Docker | Bổ sung env mẫu/helper và truyền biến trong Compose; build frontend/backend | Local chạy chế độ thường; không màn hình “mở khóa thử nghiệm”; backend không cần đổi DB sang tên thử |
| 10. Kiểm thử | Unit + MySQL race + browser giả lập SMTP, sau đó email thật trên Docker local | Đạt danh sách 10.6; test mail thật có người nhận được đồng ý, không dùng địa chỉ giả/khách hàng |
| 11. Chuyển đổi và bàn giao | Kiểm tra email cần dùng, xác nhận mốc OTP và xử lý phiên trước OTP, kiểm tra lại ứng dụng | Chỉ triển khai local; không tự deploy VPS hoặc thu hồi hàng loạt khi startup/rebuild |

Không tạo schema hay thay `.env` trong lượt lập kế hoạch này. Khi triển khai phải hoàn thành backend và frontend tương thích trước khi bật chính sách local.

### 10.4 Phạm vi file cần thay

| Khu vực | File/thành phần |
|---|---|
| DB | Migration tiến tới trong `database/`; chỉ chọn số migration sau khi kiểm tra hiện trạng |
| Backend xác thực | `backend/src/modules/identity/session.routes.js`, `sessionService.js`, `passwordChangeService.js`, cấu hình phiên và các service OTP/browser trust mới trong cùng module |
| Tính nhất quán bảo mật | Các đường đổi email/password/status đang có, middleware kiểm tra phiên và đường đăng nhập/đăng ký legacy |
| Mail | Tái dùng `backend/src/integrations/mail/smtp.js`; thêm template OTP riêng, không log payload thư |
| Frontend | `LoginPage.jsx`, `AuthContext.jsx`, `sessionCoordinator.js`, `sessionRequest.js` khi cần; `ProfilePage.jsx` cho trust; quản lý phiên chỉ đổi metadata/cảnh báo liên quan |
| API client/Swagger | Khai báo API OTP/trust, mã lỗi và response envelope; không làm thay đổi shape phiên thành công hiện có |
| Cấu hình | `.env.example`, helper `backend/scripts/configure-session-local.js`, Compose dev; Compose simple dùng `env_file` nên kiểm tra biến thực tế trong container sau recreate |
| Kiểm thử/tài liệu | Test unit/integration/E2E riêng cho OTP/trust, cập nhật hướng dẫn chạy local và DevTools |

Chỉ thay transport/coordinator nơi thực sự cần cho trạng thái xác thực trung gian; không refactor nghiệp vụ hoặc chuyển kiến trúc trong cùng đợt.

### 10.5 Trải nghiệm local sau khi bàn giao

**Lần đầu trên một browser:**

1. Mở `http://localhost:5173/login`, nhập tài khoản và mật khẩu.
2. Backend gửi OTP tới email hiện có của tài khoản; UI hiện email che và ô nhập mã.
3. Nhập mã 6 số nhận qua email; có thể chọn “Tin cậy trình duyệt này trong 30 ngày” (mặc định chưa chọn).
4. Đúng mã → tạo phiên, vào ứng dụng; nếu đã chọn tin cậy thì ghi cookie/grant.

**Các lần sau:**

- Có phiên hợp lệ/F5/tab mới: refresh như hiện tại, không gửi OTP chỉ vì mở tab.
- Đã đăng xuất nhưng grant còn hợp lệ: nhập mật khẩu → vào ứng dụng, không gửi OTP.
- Không chọn tin cậy lần trước, hết 30 ngày, private profile, xóa cookie hoặc bị thu hồi trust: nhập mật khẩu → nhận OTP.
- Đổi tài khoản trên cùng browser: kiểm tra grant của tài khoản mới, không dùng grant của tài khoản cũ.
- Đăng xuất thường giữ trust; “Quên trình duyệt này” thu hồi trust và phiên liên kết. “Đăng xuất tất cả” tăng token version nên cũng làm mất trust phiên bản cũ; UI phải cảnh báo.
- Ghi nhớ phiên 30 ngày và tin cậy browser 30 ngày là hai lựa chọn độc lập, không tự gia hạn cho nhau.

**Email tài khoản cũ:** lần OTP đầu xác nhận quyền nhận thư của đúng email hiện tại; không tự đánh dấu đã xác minh từ dữ liệu có sẵn. Nếu email sai/không nhận được, báo quy trình hỗ trợ, không cho tự thay địa chỉ trong form OTP.

**Chuyển đổi phiên cũ:** trước khi bật bắt buộc cho toàn bộ local, đề xuất một thao tác chuyển đổi có xác nhận để thu hồi phiên/JWT trước OTP và lưu mốc áp dụng, sau khi các tài khoản cần dùng đã được đối soát email. Không tự chạy thao tác này khi build, restart hoặc mở trang; phạm vi thu hồi phải được xác nhận lúc triển khai. Chưa thực hiện thu hồi trong kế hoạch này.

### 10.6 Ma trận nghiệm thu local

| Ca | Kết quả phải quan sát |
|---|---|
| Đúng mật khẩu, browser mới | Nhận thư thật, hiện bước OTP, chưa có access/refresh phiên mới trước xác minh |
| Sai mật khẩu/LOCKED | Không gửi mail, không cấp phiên |
| OTP đúng | Chỉ một lần thành công; nhận cookie refresh và access memory-only |
| OTP sai/hết hạn/dùng lại | Báo lỗi rõ, không tạo phiên; counter không reset bằng resend/login lại |
| Gửi lại | 60 giây mới gửi; mã trước không dùng được; lỗi SMTP không báo đã giao thư |
| Tin cậy và đăng xuất/login | Trong hạn không có email OTP mới; không bỏ qua việc nhập mật khẩu |
| Browser khác/private/xóa cookie | Bắt OTP mới |
| Hai tài khoản/hai tab | Không dùng nhầm grant, challenge hoặc response của tài khoản khác |
| Refresh/F5 | Không gửi mail; chỉ dùng phiên hợp lệ |
| Quên browser/đăng xuất tất cả | Phiên/trust bị vô hiệu đúng phạm vi; đăng nhập mới cần OTP |
| Đổi/reset mật khẩu, khóa/mở khóa, đổi email | Không giữ grant cũ; endpoint legacy/expired-password không bypass |
| SMTP mất mạng/từ chối/timeout | UI lỗi rõ; không fallback password-only, không tự gửi liên tục |
| Local thường | Không cần cờ LOCAL_SESSION_TEST, DB test, harness hay danh sách ID mở khóa |
| Hồi quy | Quản lý phiên SUPER_ADMIN, ảnh/PDF/DOCX/Excel, upload/download và scope nghiệp vụ đã có vẫn hoạt động |

Gửi email thật là kiểm chứng thủ công có giới hạn; không đưa địa chỉ nhận, OTP, SMTP password hoặc token vào Playwright trace/video/screenshot. Chỉ gửi tới tài khoản/hộp thư được người dùng đồng ý.

### 10.7 Cách chạy sau khi đã triển khai

Đây là quy trình dự kiến, chưa phải lệnh kích hoạt OTP có thể dùng ngay:

1. Backup và áp dụng đúng migration OTP mới đã được kiểm thử, không chạy toàn bộ migration pending ngoài phạm vi.
2. Helper cấu hình sinh secret còn thiếu, giữ các secret cũ, bật cấu hình OTP/trust cho local và giữ các cờ thử nghiệm `false`.
3. Build rồi recreate riêng backend/frontend bằng `docker-compose.simple.yml`; giữ MySQL và volumes.
4. Kiểm tra health, cấu hình không-secret trong container và đăng nhập bằng browser profile riêng tại đúng origin.
5. Hoàn tất các ca gửi thư thật, trust và thu hồi ở mục 10.6.

Không cần Redis cho bản đầu, không mở cổng backend/MySQL ra ngoài, không cần bật CAPTCHA thử nghiệm. Không dùng `update.sh` hoặc thao tác VPS cho đợt local này.

## 11. Triển khai OTP và sử dụng trên local

Phần trên giữ lịch sử thiết kế; mục này mô tả code đã triển khai. Không dùng cohort/danh sách ID mở khóa. Chưa triển khai VPS, chưa nghiệm thu toàn bộ nghiệp vụ và chưa chứng minh thư thật tới Inbox bằng các kiểm thử giả lập SMTP.

### Cấu hình và chuyển đổi

1. Backup DB và `.env`, kiểm tra đúng `station_management` local và các migration 268–270. Áp dụng riêng `database/271-email-otp-and-browser-trust.sql`, rồi ghi checksum SHA-256 vào `schema_migrations` theo cơ chế hiện có. Không chạy mọi migration pending.
2. Tại thư mục gốc chạy:

   ```powershell
   node backend\scripts\configure-session-local.js --apply --origin=http://localhost:5173 --enable-email-otp
   ```

   Helper giữ khóa JWT/access cũ, chỉ sinh `OTP_HMAC_SECRET` khi thiếu; bật `AUTH_EMAIL_OTP_ENABLED`/`AUTH_BROWSER_TRUST_ENABLED`, giữ các cờ thử nghiệm `false`. SMTP phải có cấu hình hợp lệ. Không in hoặc commit khóa.
3. Build rồi recreate riêng frontend/backend, không xóa MySQL/volumes:

   ```powershell
   docker compose -f docker-compose.simple.yml build backend frontend
   docker compose -f docker-compose.simple.yml up -d --no-deps backend frontend
   ```

4. Chỉ sau khi đã đồng ý đăng xuất toàn bộ local, chạy một lần:

   ```powershell
   docker exec station-backend node scripts/activate-email-otp-local.js --apply
   ```

   Thao tác tăng `token_version` các tài khoản, thu hồi phiên đang lưu và ghi `legacy_revoked_at` cùng transaction. Chạy lại không tăng phiên bản/thu hồi thêm. Script chỉ chấp nhận origin loopback và phiên thông thường đã bật OTP; không tự chạy khi build/startup. Ngay khi bật OTP, middleware đã từ chối JWT legacy và phiên chưa qua OTP.

Không tắt cờ OTP để xử lý sự cố SMTP: DB lưu mốc áp dụng và backend sẽ từ chối khởi động password-only. Khôi phục kết nối SMTP/cấu hình hoặc thực hiện quy trình phục hồi có kiểm soát; không bỏ xác minh.

### Đăng nhập và kiểm tra

- Mở đúng `http://localhost:5173/login`, không chuyển lẫn sang `127.0.0.1`.
- Nhập mật khẩu, nhận mã email 6 số rồi xác nhận. “Tin cậy trình duyệt này trong 30 ngày” không tự được chọn. Nếu mật khẩu hết hạn, xác minh OTP trước rồi đổi mật khẩu và đăng nhập lại.
- Gửi lại cần đợi 60 giây; mã cũ mất hiệu lực, số lần nhập sai không reset. Ngân sách tối đa 5 thư/giờ, 10 thư/ngày và 20 mã sai/giờ/tài khoản; giới hạn 5 mã sai/challenge. Các bucket tính theo giờ/ngày UTC của DB.
- Lỗi SMTP trả lỗi thật, không cấp phiên. Tài khoản mới đã được tạo nhưng gửi thư lỗi vẫn tồn tại; gửi lại từ bước OTP hoặc đăng nhập lại sau cooldown, không đăng ký trùng.
- Profile có **Trình duyệt tin cậy**. Quên browser thu hồi grant và phiên liên kết, có thể đăng xuất chính mình. SUPER_ADMIN xem/thu hồi cho tài khoản khác tại quản lý phiên; ADMIN không được quyền này.
- Cookie local: `tmt_login_local` (challenge, tối đa 30 phút), `tmt_browser_local` (browser proof) và refresh cookie hiện có. Xem ở DevTools → Application → Cookies; HttpOnly không đọc bằng JavaScript. HTTPS dùng `__Host-tmt_login`/`__Host-tmt_browser`, Secure/SameSite Strict.
- Access token chỉ trong bộ nhớ; không tìm trong Local Storage. Không chụp/chia sẻ cookie, mã OTP, token hoặc khóa cấu hình.
- Chưa có giới hạn số máy, fingerprint, IP/User-Agent hoặc tự thay email/khôi phục email bị mất. Email sai cần quy trình hỗ trợ; không bỏ OTP.

### Kiểm thử không gửi email thật

```powershell
node --test backend\tests\emailOtpConfig.test.js frontend\src\features\identity\sessionCoordinator.test.js
npm --prefix backend run test:auth:integration
```

Integration dùng MySQL tạm, fake accounts và SMTP capture trong bộ nhớ; kiểm tra migration lặp, counter/consume/trust/thu hồi và các đường phiên. Không áp dụng fixture lên DB đang dùng. Các bài browser giả lập không chứng minh giao thư SMTP thật; người dùng kiểm tra hộp thư khi tự đăng nhập trên local.

Đã chạy integration với cả `RUN_AUTH_SESSION_BROWSER_TEST=1` và `RUN_AUTH_MEDIA_BROWSER_TEST=1`: OTP/trust qua browser và route thật, cùng hồi quy phiên/ảnh/PDF/ZIP, đều đạt; migration 269–271 chạy lặp qua MySQL CLI đạt. Unit cấu hình OTP/coordinator và frontend production build đạt. Docker local đã backup, áp dụng riêng 271, bật cấu hình thường, build/recreate hai service ứng dụng và chuyển đổi phiên cũ một lần; chạy lại script không thu hồi thêm. MySQL giữ nguyên volume, health backend 200. Browser profile sạch mở được giao diện local, gọi đúng `/api/auth/session/login`; tài khoản giả không tồn tại bị từ chối `INVALID_CREDENTIALS` (400). Không đăng nhập tài khoản thật hoặc gửi thư thật trong kiểm thử tự động; việc nhận thư Inbox/Spam vẫn để người dùng tự xác nhận.

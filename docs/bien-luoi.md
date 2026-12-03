# Biên lưới: cách đọc kết quả mô phỏng

## Công cụ này dùng để làm gì?

Màn **Biên lưới** so sánh một số mức biên lợi nhuận trên dữ liệu nến 1 giờ của cặp OKX đã chọn. Mục tiêu là tìm mức có kết quả mô phỏng tốt nhất trong các mức cho kết quả dương ở cả hai nửa thời gian của từng cửa sổ dữ liệu.

Đây là công cụ tham khảo trên dữ liệu lịch sử, không phải cam kết lợi nhuận, tín hiệu an toàn, hay lệnh giao dịch. Công cụ không tự quyết định phạm vi giá của lưới và không hiển thị lời khuyên về số lượng lưới; người dùng vẫn phải đặt các thông số đó trên OKX và tự kiểm tra rủi ro.

## Ba cửa sổ thời gian

Kết quả luôn có ba thẻ, theo thứ tự:

- **7 ngày — Gần đây:** phản ánh ngắn hạn và nhạy hơn với biến động mới.
- **30 ngày — Trung hạn:** lựa chọn mặc định để đọc lý do và hướng dẫn nhập biên.
- **90 ngày — Dài hạn:** dùng để kiểm tra độ bền của kết quả trên giai đoạn dài hơn.

Dữ liệu hồi cứu được tải cho khoảng 90 ngày rồi cắt thành ba cửa sổ gần nhất. Trong mỗi cửa sổ, engine thử **18 mức biên nội bộ từ 0,3% đến 2,0%, bước 0,1 điểm phần trăm**; danh sách này không phải một lựa chọn người dùng trên giao diện.

Cần phân biệt hai loại thiếu dữ liệu:

- **Lỗi cấp request:** xảy ra trước khi so sánh, chẳng hạn dữ liệu không phải mảng nến hợp lệ, timestamp không tăng dần/trùng, nến mới nhất quá cũ hoặc nằm quá xa trong tương lai, có gap quá lớn, hoặc toàn bộ dữ liệu không trải đủ tối thiểu 7 ngày. Khi đó toàn bộ lần phân tích bị từ chối và trang không hiển thị các thẻ kết quả.
- **Trạng thái từng cửa sổ:** request tổng thể hợp lệ nhưng một cửa sổ riêng lẻ không trải đủ 7/30/90 ngày, hoặc 18 mức thử không có mức nào dương ở cả hai nửa thời gian. Khi đó chỉ thẻ tương ứng hiển thị **Chưa đủ dữ liệu** hoặc **Kết quả chưa ổn định**; các thẻ khác vẫn có thể có kết quả và thẻ lỗi không được coi là đề xuất.

Với mỗi thẻ, việc đánh giá dùng toàn bộ cửa sổ hồi cứu tương ứng để tính kết quả, rồi chạy riêng nửa đầu và nửa sau để kiểm tra tính ổn định. Đây là kiểm tra hai nửa trong cùng phạm vi lịch sử của thẻ, không phải dự báo tương lai và không lấy thêm nến ngoài cửa sổ đó.

Phạm vi giá và số ô lưới không phải thông số được công cụ chốt sẵn cho tương lai. Engine lấy cực trị giá quan sát được để dựng từng lần mô phỏng: lần chạy toàn cửa sổ dùng cực trị của toàn bộ cửa sổ, chỉ biết đầy đủ khi đã có dữ liệu đến cuối kỳ; hai lần chạy kiểm tra nửa đầu và nửa sau dùng cực trị và số ô của từng nửa riêng. Vì vậy số ô trong mô phỏng không phải lời khuyên cố định về phạm vi giá hoặc số lưới mà người dùng sẽ gặp trong tương lai.

## Ý nghĩa các chỉ số

- **Biên mỗi ô:** mức `margin_pct` được mô phỏng và hiển thị dưới dạng phần trăm; đây là giá trị có thể nhập vào mục “Lợi nhuận trên mỗi lưới” của OKX khi thẻ 30 ngày có kết quả hợp lệ.
- **Tổng kết quả:** `total_pnl / investment × 100`, hiển thị dưới dạng phần trăm trên lần chạy đã chọn.
- **Nhịp hoàn tất:** số chu kỳ hoàn tất trung bình mỗi ngày trong cửa sổ đó.
- **Mức giảm lớn nhất:** mức drawdown lớn nhất của đường vốn mô phỏng, tính theo phần trăm vốn đầu tư (`max_drawdown / investment × 100`) của lần chạy.
- **Nửa đầu / nửa sau:** kết quả của cùng mức biên khi chạy riêng trên hai nửa dữ liệu. Hai giá trị này phải dương để mức biên được coi là ổn định.

Khi có nhiều mức ổn định, engine chọn theo thứ tự: tổng kết quả cao hơn; nếu bằng nhau thì mức giảm lớn nhất thấp hơn; tiếp theo là nhiều chu kỳ hoàn tất hơn; cuối cùng là biên lớn hơn. Vì vậy, “được chọn” chỉ mô tả tiêu chí xếp hạng của mô phỏng, không có nghĩa là mức đó an toàn hoặc phù hợp với mọi tài khoản.

## Các giả định quan trọng

- Nguồn dữ liệu là nến công khai OKX, khung **1h**, không dùng tài khoản hay API key.
- Luồng biên lưới hiện mô phỏng với phí giao dịch và trượt giá bằng `0`; kết quả thực tế có thể thấp hơn do phí, spread, trượt giá, funding, thanh khoản và điều kiện khớp lệnh.
- Các vị thế còn mở được đóng ở cuối cửa sổ mô phỏng để tính kết quả cuối kỳ.
- Nến OHLC không cho biết thứ tự chính xác của mọi lần chạm giá trong cùng một nến. Vì vậy đường vốn là kết quả của quy tắc mô phỏng, không phải lịch sử khớp lệnh thật.
- Kiểm tra cấp request yêu cầu timestamp tăng dần, không trùng, khoảng cách giữa hai nến không quá 1,5 giờ, nến mới nhất không cũ quá 2 giờ (và không nằm quá 1 giờ trong tương lai), cùng tổng dữ liệu tối thiểu đủ cho cửa sổ 7 ngày. Request lỗi hoặc dữ liệu không đạt kiểm tra sẽ hiển thị lỗi và không giữ lại kết quả cũ; đây khác với thẻ 30/90 ngày riêng lẻ bị thiếu phạm vi ở phần trên.

## Cách dùng trên trang

1. Sau khi tải danh sách OKX, trang chọn lại cặp hợp lệ gần nhất đã lưu trong trình duyệt này. Lần đầu dùng hoặc khi cặp cũ không còn trong danh sách, trang chọn BTC-USDT-SWAP nếu có. Bạn có thể đổi cặp trước khi bấm **Phân tích biên lưới**.
2. Chờ kết quả tải xong. Trong lúc request đang chạy, nút bị khóa; nếu đổi cặp, kết quả của request cũ không được dùng cho cặp mới và cần phân tích lại.
3. Bấm từng thẻ **7 ngày**, **30 ngày** hoặc **90 ngày** để đổi cửa sổ đang xem. Việc chọn thẻ đổi kỳ của bảng đối chiếu và đường vốn; phần “Kết quả kỳ 30 ngày” cùng hướng dẫn nhập trên OKX vẫn dựa trên thẻ 30 ngày mặc định.
4. Bấm **Xem diễn biến mô phỏng** để mở/đóng biểu đồ. Biểu đồ được vẽ cho thẻ đang chọn; nếu không đủ hai điểm hợp lệ, giao diện báo không đủ dữ liệu thay vì vẽ đường sai.

Khi có danh sách OKX, nút phân tích chỉ bật nếu mã đã nhập thuộc danh sách. Xóa mã hoặc nhập dở một mã khác sẽ xóa kết quả đang xem và giữ lại lựa chọn hợp lệ gần nhất cho lần mở sau. Nếu không tải được danh sách, ô để trống và bạn có thể tự nhập mã USDT-SWAP. Nếu yêu cầu nến thất bại, trang hiển thị lỗi.

## Khi không có biên đạt

Chọn thẻ kỳ muốn xem. Lý do trên thẻ ghi số mức biên có lãi trong nửa đầu và nửa sau. Để đạt, **cùng một biên** phải có tổng lãi/lỗ lớn hơn 0 ở cả hai nửa. Hòa vốn ở một nửa cũng khiến biên bị loại.

Chọn mức biên trong bảng đối chiếu để xem hai nửa đặt cạnh nhau. Biên ban đầu là 1,0% nếu có, hoặc mức gần nhất. Bạn có thể xem từng mức tính được mà không phải tải lại nến.

| Chỉ số | Cách đọc |
| --- | --- |
| Số vòng đã khớp | Số vòng mua rồi bán lại theo lưới đã hoàn tất trong nửa kỳ. Lần đóng vị thế để kết toán cuối kỳ không tính là một vòng. |
| Lãi từ các vòng lưới | Tổng lãi của những vòng đã hoàn tất, tính theo phần trăm vốn đầu nửa kỳ. |
| Lãi/lỗ vị thế còn giữ | Lãi/lỗ của lượng tài sản còn giữ ngay trước khi kết toán theo giá đóng cuối nửa kỳ, cùng đơn vị với lãi từ các vòng. |
| Tổng lãi/lỗ | Tổng hai khoản trên trước khi làm tròn. Đây là số dùng để xét đạt cho từng nửa. |

Ví dụ, 30 vòng lưới lãi tổng cộng 2,93% nhưng phần vị thế còn giữ lỗ 6,92% thì nửa kỳ lỗ khoảng 3,99%. Số vòng dương vẫn có thể đi cùng tổng lãi/lỗ âm. Nếu kỳ thiếu lịch sử để chạy mô phỏng, giao diện báo thiếu dữ liệu.

## Giới hạn khi diễn giải

Không nên dùng một cửa sổ hoặc một đường vốn riêng lẻ để suy ra lợi nhuận tương lai. Hãy xem đồng thời 7/30/90 ngày, hai nửa thời gian, drawdown, số chu kỳ, chất lượng dữ liệu và các chi phí thực tế của tài khoản. Kết quả live còn phụ thuộc vào giá hiện tại, trạng thái thị trường, funding, thanh khoản và cách cấu hình lưới trên OKX.

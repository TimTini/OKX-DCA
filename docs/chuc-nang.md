# Công cụ và cách đọc kết quả

| Bạn muốn biết gì? | Mở công cụ | Hướng dẫn |
| --- | --- | --- |
| Nếu áp dụng bộ lệnh DCA này trên nến lịch sử thì các chu kỳ diễn ra thế nào? | [Kiểm tra DCA](https://timtini.github.io/OKX-DCA/#dca) | [Tham số, bảng mức lệnh, biểu đồ và chu kỳ](dca.md) |
| Biên lưới nào đáp ứng tiêu chí mô phỏng trong từng kỳ? | [Biên lưới](https://timtini.github.io/OKX-DCA/#grid-margin) | [Chọn kỳ, đọc biên, lợi suất và mức sụt giảm](bien-luoi.md) |
| Cặp USDT-SWAP nào đang có nhiều nhịp giá đủ lớn trong cửa sổ đã chọn? | [Quét biến động](https://timtini.github.io/OKX-DCA/#volatility) | [Điều kiện quét, độ phủ và thứ hạng](quet-bien-dong.md) |
| Cùng một tập chu kỳ có thể được biểu diễn bằng những cách nào? | [Demo biểu đồ](https://timtini.github.io/OKX-DCA/demo.html) | [Sáu biểu đồ mẫu](#sáu-biểu-đồ-mẫu) |

## Điều hướng và dữ liệu

Ba công cụ ở thanh điều hướng dùng được qua liên kết trực tiếp. Nút Quay lại và Tiến của trình duyệt chuyển giữa các công cụ đã mở. Liên kết có phần sau dấu thăng không hợp lệ sẽ mở DCA. Trang demo có đường dẫn riêng và nút **Về Backtest**.

DCA và biên lưới đọc nến từ OKX khi chạy. Scanner nhận giá trong lúc tab mở. Demo sử dụng dữ liệu cố định đóng gói sẵn. Vì vậy số liệu demo vẫn xem được khi trình duyệt tải được trang nhưng không kết nối được OKX. Cả bốn màn hình đều chạy trong trình duyệt và không đặt lệnh.

## Sáu biểu đồ mẫu

Trang demo dùng cùng **14 chu kỳ giả lập**. SO là lệnh an toàn, TP là chốt lời. Lãi/lỗ ở đây dùng đơn vị minh họa. Ví dụ, chu kỳ 1 lãi 8,2 và chu kỳ 2 lỗ 4,1, nên sau hai chu kỳ tổng là 4,1. Tổng của cả 14 chu kỳ là **24,6**.

| Biểu đồ | Mục đích và cách đọc |
| --- | --- |
| Hai nửa trục | So sánh giá từng đi ngược bao xa và hồi bao nhiêu để về giá thoát. Hai cột phần trăm nằm ở hai phía mốc 0. |
| Cột cạnh nhau | Đặt hai độ lớn phần trăm trên cùng thang đo để so trực tiếp trong một chu kỳ. |
| Cột chồng 100% | Xem tỷ trọng của giảm và hồi trong tổng hai độ lớn. Cột có tỷ trọng giảm lớn nhất chưa chắc có mức giảm tuyệt đối lớn nhất. |
| Cột lãi/lỗ và đường tích lũy | Cột thể hiện đóng góp riêng của chu kỳ. Đường xanh dương cộng dồn các cột tới chu kỳ đó. Hai chuỗi dùng chung thang lãi/lỗ và mốc 0. |
| Phân tán | Mỗi điểm là một chu kỳ. Trục ngang là số SO khớp, trục dọc là lãi/lỗ. Viền vàng đánh dấu chu kỳ không đóng bằng TP. Hai điểm trùng hoặc gần nhau có thể che nhau. |
| Thác nước | Mỗi bậc bắt đầu từ tổng của các chu kỳ trước. Cột cuối nối mốc 0 với tổng 24,6 để đối chiếu với điểm cuối của đường tích lũy. |

Các biểu đồ demo tự vẽ lại khi kích thước cửa sổ thay đổi. Để xem chu kỳ của cặp giao dịch và tham số của bạn, dùng **Về Backtest** rồi chạy **Kiểm tra lịch sử**.

## Các phép kiểm có thể chạy lại

Từ thư mục gốc của bản sao GitHub, chạy lệnh dưới đây bằng Node.js. Các bài kiểm dùng dữ liệu cố định để người đọc có thể đối chiếu cùng một kết quả qua nhiều lần chạy.

```sh
node --test tests/test_browser_engine.cjs tests/test_grid_margin_ui.cjs tests/test_volatility_scanner.cjs tests/test_demo.cjs
```

| Chức năng | Điều được kiểm |
| --- | --- |
| DCA | So kết quả Long/Short với ca tính tay, kiểm phí, chốt lời, đóng cuối kỳ và các bất biến trên dữ liệu sinh có seed. |
| Biên lưới | Phân biệt thẻ có kết quả, thiếu dữ liệu và không có biên đạt. Kiểm chọn kỳ, mở đường vốn và xử lý điểm dữ liệu lỗi. |
| Quét biến động | Kiểm giá vừa chạm ngưỡng, loại mẫu quá hạn, cách xếp hạng, khởi động lại, retry và kết nối lại bằng dữ liệu mô phỏng. |
| Demo | Đối chiếu tọa độ cột với lãi/lỗ từng chu kỳ và tọa độ đường với tổng tích lũy trên cùng một thang đo. |

Có thể kiểm dữ liệu trực tiếp bằng cách chạy DCA rồi Biên lưới với cùng mã BTC-USDT-SWAP. Ở trang quét, bấm **Bắt đầu quét** và theo dõi giá, số nhịp, độ phủ trước khi bấm dừng. Giá và thứ hạng thay đổi theo thời điểm. Một kỳ biên lưới đủ nến vẫn có thể trả về **Kết quả chưa ổn định** nếu không có biên đạt ở cả hai nửa kỳ.

# Kiểm tra DCA

Dùng [Kiểm tra DCA](https://timtini.github.io/OKX-DCA/#dca) để trả lời hai câu hỏi. Với bộ tham số đang nhập, các mức lệnh mới sẽ nằm ở đâu? Nếu áp dụng cùng quy tắc trên nến lịch sử, giá từng đi ngược bao xa và những chu kỳ nào đã chạm chốt lời?

## Nhập thông số

Chọn hợp đồng USDT-SWAP, khung nến, số ngày và hướng **Long** hoặc **Short**, rồi bấm **Kiểm tra lịch sử**. Giới hạn số ngày thay đổi theo khung nến. Ứng dụng ghi nhớ biểu mẫu trong trình duyệt nếu được phép. Nếu danh sách cặp từ OKX tải lỗi, có thể thử các cặp mặc định. Việc tính vẫn cần nến thật từ OKX.

| Trường | Tác dụng |
| --- | --- |
| Lệnh gốc | Số tiền dành cho lần vào đầu tiên. |
| Lệnh an toàn tối đa | Số lệnh có thể thêm khi giá đi ngược hướng. Giá trị 0 chỉ dùng lệnh gốc. Mặc định 26 cho bảng gồm 27 mức kể cả lệnh gốc. |
| Bước giá % và hệ số nhân bước | Bước đầu là độ lệch so với giá vào. Các bước sau được nhân rồi cộng dồn. Với bước 2% và hệ số 1, hai lệnh thêm đầu ở độ lệch 2% và 4%. |
| SO1 / lệnh gốc và hệ số nhân khối lượng | Tỷ lệ đầu quyết định số tiền cho lệnh thêm thứ nhất. Mỗi lệnh thêm sau lấy số tiền của lệnh thêm trước nhân với hệ số. |
| Mức chốt lời (%) | Tính từ giá vốn trung bình sau các lần khớp. Long chốt ở phía trên giá vốn, Short chốt ở phía dưới. Mức chốt lời Short phải nhỏ hơn 100% để giá thoát dương. |

## Bảng mức lệnh và bảng chu kỳ

**Bảng mức lệnh** dùng giá đóng của nến mới nhất để minh họa một lần vào mới. Các cột cho biết giá khớp giả định, độ lệch so với giá vào, giá vốn trung bình, mức chốt lời và phần trăm cần hồi. Giá vốn bằng tổng số tiền đã vào chia tổng số lượng đã mua hoặc bán.

Ví dụ Long với lệnh gốc 100 tại giá 100 và một lệnh thêm 100 tại giá 98. Tổng số lượng là 1 + 100/98. Giá vốn mới khoảng **98,9899** và mức chốt lời 1% khoảng **99,9798**. Một lệnh mới ngoài thị trường có thể khớp ở giá khác.

**Bảng chu kỳ** dùng lịch sử từ đầu khoảng đã chọn. Mỗi dòng cho biết giá và lúc vào, mức đi ngược, mức hồi tới giá thoát, số lệnh thêm đã khớp và thời gian chu kỳ. Bấm tiêu đề cột để sắp xếp. Chọn một dòng để tô vùng thời gian tương ứng trên biểu đồ nến. Nhãn **chưa xong** đánh dấu chu kỳ chưa chạm chốt lời khi dữ liệu kết thúc.

## Biểu đồ và kết luận

- **Biểu đồ giá** đặt các dấu lệnh thêm, chốt lời và thoát cuối kỳ lên nến lịch sử. Giữ Shift và kéo chuột trái để đo chênh lệch giá, phần trăm và khoảng cách theo số nến. Nhả Shift để đóng thước.
- **Biểu đồ chu kỳ** cho thấy từng chu kỳ đã đi ngược bao xa và hồi lại bao nhiêu. Cuộn để phóng to hoặc thu nhỏ, kéo ngang để xem nhóm chu kỳ khác, nhấp đúp để về toàn bộ. Trên màn hình cảm ứng, dùng hai ngón để đổi mức phóng và một ngón để kéo.
- **Kết luận** nêu độ dài dữ liệu thực tế và mức đi ngược lớn nhất đã quan sát. Để hiểu con số này, tìm chu kỳ tương ứng trong bảng và xem đoạn nến được tô. Công cụ không tính giá thanh lý cho tài khoản cá nhân.

## Giả định của mô phỏng

Mô phỏng bắt đầu ở giá mở của nến đầu tiên. Trong từng nến, bộ tính thử cả hai thứ tự đi qua đỉnh và đáy rồi chọn kịch bản thận trọng theo quy tắc của chương trình, ưu tiên trường hợp ít chu kỳ chạm chốt lời hơn. Nến OHLC chỉ ghi giá mở, cao, thấp và đóng, nên không thể khôi phục thứ tự giao dịch thật.

Giao diện dùng phí và trượt giá bằng 0. Cuối khoảng dữ liệu, vị thế còn mở được đóng ở giá cuối để kết toán. Nếu OKX báo nến cuối đang hình thành, trang hiển thị cảnh báo. Chạy lại sau khi nến đóng có thể cho kết quả khác.

Khi đổi thông số, hãy bấm **Kiểm tra lịch sử** lại để tải nến và tính bằng bộ mới. Nếu OKX thiếu nến hoặc lỗi sau các lần thử lại, đọc trạng thái phía trên trước khi diễn giải kết quả. Các ca tính tay cho Long, Short và các tham số biên có trong [bài kiểm engine](../tests/test_browser_engine.cjs).

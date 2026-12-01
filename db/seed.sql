INSERT INTO stores VALUES ('cedar','Cedar & Co.'),('harbor','Harbor Goods') ON CONFLICT DO NOTHING;
INSERT INTO integrations VALUES ('cedar-courier','cedar'),('harbor-courier','harbor') ON CONFLICT DO NOTHING;
INSERT INTO policies VALUES
 ('cedar',1,'2000-01-01','2024-01-01',14),('cedar',2,'2024-01-01',NULL,30),
 ('harbor',1,'2000-01-01',NULL,45) ON CONFLICT DO NOTHING;
INSERT INTO passages(store_id,version,section,body) VALUES
 ('cedar',1,'window','The previous window for returns was 14 days.'),
 ('cedar',2,'window','Customers can request a return within 30 days of purchase. Requests outside the return window require manual review.'),
 ('cedar',2,'manual-review','Oak desk lamps require manual review by support before courier pickup.'),
 ('cedar',2,'refund','Refunds for the original paid item amount are initiated after courier receipt. The promised refund deadline is seven days after receipt.'),
 ('harbor',1,'window','Harbor Goods allows returns within 45 days of purchase. Exceptions require manual review.'),
 ('harbor',1,'manual-review','Oak desk lamps require manual review before courier pickup.'),
 ('harbor',1,'refund','Refunds are initiated after courier receipt and are due within seven days of receipt.')
ON CONFLICT DO NOTHING;

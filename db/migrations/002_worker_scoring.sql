CREATE POLICY worker_read_audit ON audit FOR SELECT TO returns_worker USING (true);
GRANT SELECT ON audit TO returns_worker;

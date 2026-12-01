ALTER TABLE integrations ADD CONSTRAINT integrations_store_id_unique UNIQUE (store_id,id);
ALTER TABLE courier_events ADD CONSTRAINT courier_integration_store_fk
  FOREIGN KEY (store_id,integration_id) REFERENCES integrations(store_id,id);

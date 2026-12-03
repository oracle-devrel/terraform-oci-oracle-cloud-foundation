output "database_ocid" {
  value = oci_database_autonomous_database.logistics.id
}

output "database_version" {
  value = oci_database_autonomous_database.logistics.db_version
}

output "oracle_mtls_tp_connection" {
  description = "Public mTLS connection descriptor; clients also need a database wallet."
  value       = local.mtls_tp_connection
}

output "schema_owner" {
  value = "FLEETFLOWUSER"
}

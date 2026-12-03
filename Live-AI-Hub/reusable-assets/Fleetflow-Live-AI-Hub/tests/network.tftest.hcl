mock_provider "oci" {
  override_during = plan

  mock_resource "oci_database_autonomous_database" {
    defaults = {
      connection_strings = [{
        profiles = [{
          display_name       = "logisticsdb_tp"
          host_format        = "FQDN"
          session_mode       = "DIRECT"
          syntax_format      = "LONG"
          tls_authentication = "MUTUAL"
          value              = "public-mtls"
        }]
      }]
    }
  }
}

variables {
  db_name                 = "LOGISTICSDB"
  region                  = "us-chicago-1"
  compartment_ocid        = "ocid1.compartment.oc1..example"
  db_admin_password       = "ExampleOnly471!"
  DDS_LOCAL_USER_PASSWORD = "ExampleOnly471!"
  routing_snapshot_file   = "tests/fixtures/routing-snapshot.example.json"
}

run "public_mtls_bootstrap" {
  command = plan

  assert {
    condition     = oci_database_autonomous_database.logistics.is_mtls_connection_required
    error_message = "Public access must require mTLS and have no private subnet or IP allowlist."
  }
  assert {
    condition     = local.mtls_tp_connection == "public-mtls" && length(terraform_data.fleetflow_schema) == 1
    error_message = "Schema installation must use the public mTLS descriptor."
  }
  assert {
    condition     = length(terraform_data.source_schema_compatibility) == 1 && one(terraform_data.source_schema_compatibility).triggers_replace.migration == filesha256("schemas/oracle_atp/038_source_schema_compatibility.sql")
    error_message = "The source compatibility migration must run from the local checked-in SQL."
  }
  assert {
    condition     = length(terraform_data.operator_passwords) == 1 && one(terraform_data.operator_passwords).triggers_replace.users == "operator1@mail.com,operator2@mail.com"
    error_message = "Both local operators must have a password setup step."
  }
  assert {
    condition     = length(terraform_data.routing_snapshot) == 1 && one(terraform_data.routing_snapshot).triggers_replace.snapshot == filesha256("tests/fixtures/routing-snapshot.example.json")
    error_message = "Configured routing snapshots must be restored after schema setup."
  }
  assert {
    condition     = oci_database_autonomous_database.logistics.db_version == "26ai" && oci_database_autonomous_database.logistics.compute_count == 4 && oci_database_autonomous_database.logistics.data_storage_size_in_gb == 1024
    error_message = "The database must use the configured version and default sizing."
  }
}

run "external_connections_opt_in" {
  command = plan
  variables {
    external_sources_config_file = "external-sources.example.json"
  }
  assert {
    condition     = one(terraform_data.external_sources).triggers_replace.config == filesha256("external-sources.example.json")
    error_message = "Changing the external source configuration must rerun the Oracle link stage."
  }
}

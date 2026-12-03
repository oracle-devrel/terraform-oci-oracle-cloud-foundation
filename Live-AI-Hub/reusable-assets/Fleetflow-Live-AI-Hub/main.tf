locals {
  tags          = { Project = "Fleetflow Live AI Hub" }
  oracle_source = "${path.module}/schemas/oracle_atp"
  scripts       = "${path.module}/scripts"
  oracle_inputs = jsondecode(file("${local.scripts}/oracle-sources.json"))

  oracle_schema_digest = sha256(jsonencode(concat(
    [for source in concat(local.oracle_inputs.owner, local.oracle_inputs.admin, local.oracle_inputs.dependencies) : filesha256("${local.oracle_source}/${source}")],
    [for source in ["oracle-sources.json", "provision-oracle.mjs", "oracle-verify.sql"] : filesha256("${local.scripts}/${source}")]
  )))

  external_sources_digest = sha256(jsonencode(concat(
    [for source in local.oracle_inputs.external : filesha256("${local.oracle_source}/${source}")],
    [filesha256("${local.scripts}/oracle-external-sources.mjs")]
  )))

  db_profiles = flatten(oci_database_autonomous_database.logistics.connection_strings[*].profiles)
  mtls_tp_connection = try(one(distinct([
    for profile in local.db_profiles : profile.value
    if lower(profile.display_name) == "${lower(var.db_name)}_tp" &&
    profile.tls_authentication == "MUTUAL" && profile.host_format == "FQDN" &&
    profile.session_mode == "DIRECT" && profile.syntax_format == "LONG"
  ])), null)
}

resource "oci_database_autonomous_database" "logistics" {
  compartment_id                      = var.compartment_ocid
  db_name                             = upper(var.db_name)
  display_name                        = "Fleetflow Live AI Hub"
  db_version                          = "26ai"
  db_workload                         = "OLTP"
  compute_model                       = "ECPU"
  compute_count                       = var.compute_count
  data_storage_size_in_gb             = var.data_storage_size_in_gb
  license_model                       = "LICENSE_INCLUDED"
  admin_password                      = var.db_admin_password
  is_auto_scaling_enabled             = false
  is_auto_scaling_for_storage_enabled = false
  is_mtls_connection_required         = true
  freeform_tags                       = local.tags

}

resource "terraform_data" "fleetflow_schema" {
  count = var.bootstrap_oracle ? 1 : 0

  triggers_replace = {
    database_id = oci_database_autonomous_database.logistics.id
    sources     = local.oracle_schema_digest
    demo_data   = var.seed_oracle_demo_data
  }

  lifecycle {
    precondition {
      condition     = local.mtls_tp_connection != null
      error_message = "OCI did not return a direct mTLS TP descriptor for the public endpoint."
    }
  }

  provisioner "local-exec" {
    command     = "node scripts/provision-oracle.mjs"
    working_dir = path.module

    environment = {
      FLEETFLOW_ORACLE_CONNECT        = local.mtls_tp_connection
      FLEETFLOW_ORACLE_DB_OCID        = oci_database_autonomous_database.logistics.id
      FLEETFLOW_OCI_REGION            = var.region
      FLEETFLOW_OCI_AUTH              = var.oci_auth
      FLEETFLOW_OCI_CONFIG_PROFILE    = var.oci_config_profile == null ? "DEFAULT" : var.oci_config_profile
      FLEETFLOW_EXPECTED_DB_NAME      = upper(var.db_name)
      FLEETFLOW_ORACLE_ADMIN_PASSWORD = var.db_admin_password
      FLEETFLOW_ORACLE_DB_PASSWORD    = var.fleetflow_schema_password == null ? "" : var.fleetflow_schema_password
      FLEETFLOW_SEED_ORACLE_DEMO_DATA = tostring(var.seed_oracle_demo_data)
    }
  }
}

resource "terraform_data" "external_sources" {
  count = var.bootstrap_oracle && var.external_sources_config_file != null ? 1 : 0

  triggers_replace = {
    schema_setup = one(terraform_data.fleetflow_schema[*].id)
    config       = filesha256(var.external_sources_config_file)
    sources      = local.external_sources_digest
  }

  provisioner "local-exec" {
    command     = "node scripts/provision-oracle.mjs configure-links"
    working_dir = path.module

    environment = {
      FLEETFLOW_ORACLE_CONNECT        = local.mtls_tp_connection
      FLEETFLOW_ORACLE_DB_OCID        = oci_database_autonomous_database.logistics.id
      FLEETFLOW_OCI_REGION            = var.region
      FLEETFLOW_OCI_AUTH              = var.oci_auth
      FLEETFLOW_OCI_CONFIG_PROFILE    = var.oci_config_profile == null ? "DEFAULT" : var.oci_config_profile
      FLEETFLOW_EXPECTED_DB_NAME      = upper(var.db_name)
      FLEETFLOW_ORACLE_ADMIN_PASSWORD = var.db_admin_password
      FLEETFLOW_ORACLE_DB_PASSWORD    = var.fleetflow_schema_password == null ? "" : var.fleetflow_schema_password
      FLEETFLOW_EXTERNAL_SOURCES_FILE = abspath(var.external_sources_config_file)
    }
  }
}

resource "terraform_data" "source_schema_compatibility" {
  count = var.bootstrap_oracle ? 1 : 0

  triggers_replace = {
    database_id  = oci_database_autonomous_database.logistics.id
    migration    = filesha256("${local.oracle_source}/038_source_schema_compatibility.sql")
    provisioner  = filesha256("${local.scripts}/provision-compat.mjs")
    schema_setup = one(terraform_data.fleetflow_schema[*].id)
  }

  lifecycle {
    precondition {
      condition     = local.mtls_tp_connection != null
      error_message = "OCI did not return a direct mTLS TP descriptor for the public endpoint."
    }
  }

  provisioner "local-exec" {
    command     = "node scripts/provision-compat.mjs"
    working_dir = path.module

    environment = {
      FLEETFLOW_ORACLE_CONNECT        = local.mtls_tp_connection
      FLEETFLOW_ORACLE_DB_OCID        = oci_database_autonomous_database.logistics.id
      FLEETFLOW_OCI_REGION            = var.region
      FLEETFLOW_OCI_AUTH              = var.oci_auth
      FLEETFLOW_OCI_CONFIG_PROFILE    = var.oci_config_profile == null ? "DEFAULT" : var.oci_config_profile
      FLEETFLOW_EXPECTED_DB_NAME      = upper(var.db_name)
      FLEETFLOW_ORACLE_ADMIN_PASSWORD = var.db_admin_password
      FLEETFLOW_ORACLE_DB_PASSWORD    = var.fleetflow_schema_password == null ? "" : var.fleetflow_schema_password
    }
  }
}

resource "terraform_data" "operator_passwords" {
  count = var.bootstrap_oracle ? 1 : 0

  triggers_replace = {
    database_id  = oci_database_autonomous_database.logistics.id
    schema_setup = one(terraform_data.fleetflow_schema[*].id)
    users        = join(",", sort([for user in split(",", var.FLEETFLOW_DDS_LOCAL_USERS) : lower(trimspace(user))]))
    provisioner  = filesha256("${local.scripts}/provision-operators.mjs")
  }

  provisioner "local-exec" {
    command     = "node scripts/provision-operators.mjs"
    working_dir = path.module

    environment = {
      FLEETFLOW_ORACLE_CONNECT          = local.mtls_tp_connection
      FLEETFLOW_ORACLE_DB_OCID          = oci_database_autonomous_database.logistics.id
      FLEETFLOW_OCI_REGION              = var.region
      FLEETFLOW_OCI_AUTH                = var.oci_auth
      FLEETFLOW_OCI_CONFIG_PROFILE      = var.oci_config_profile == null ? "DEFAULT" : var.oci_config_profile
      FLEETFLOW_EXPECTED_DB_NAME        = upper(var.db_name)
      FLEETFLOW_ORACLE_ADMIN_PASSWORD   = var.db_admin_password
      FLEETFLOW_DDS_LOCAL_USERS         = var.FLEETFLOW_DDS_LOCAL_USERS
      FLEETFLOW_DDS_LOCAL_USER_PASSWORD = var.DDS_LOCAL_USER_PASSWORD
    }
  }
}

resource "terraform_data" "routing_snapshot" {
  count = var.bootstrap_oracle && var.routing_snapshot_file != null ? 1 : 0

  triggers_replace = {
    database_id  = oci_database_autonomous_database.logistics.id
    schema_setup = one(terraform_data.source_schema_compatibility[*].id)
    snapshot     = filesha256(var.routing_snapshot_file)
    provisioner  = filesha256("${local.scripts}/restore-routing-snapshot.mjs")
    validation   = filesha256("${local.scripts}/routing-snapshot.mjs")
  }

  provisioner "local-exec" {
    command     = "node scripts/restore-routing-snapshot.mjs"
    working_dir = path.module

    environment = {
      FLEETFLOW_ORACLE_CONNECT     = local.mtls_tp_connection
      FLEETFLOW_ORACLE_DB_OCID     = oci_database_autonomous_database.logistics.id
      FLEETFLOW_OCI_REGION         = var.region
      FLEETFLOW_OCI_AUTH           = var.oci_auth
      FLEETFLOW_OCI_CONFIG_PROFILE = var.oci_config_profile == null ? "DEFAULT" : var.oci_config_profile
      FLEETFLOW_EXPECTED_DB_NAME   = upper(var.db_name)
      FLEETFLOW_ORACLE_DB_PASSWORD = var.fleetflow_schema_password == null ? "" : var.fleetflow_schema_password
      FLEETFLOW_SNAPSHOT_PATH      = abspath(var.routing_snapshot_file)
    }
  }
}

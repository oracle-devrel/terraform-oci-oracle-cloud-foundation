variable "region" {
  description = "OCI region that offers Autonomous Database Serverless 26ai with Deep Data Security."
  type        = string
}

variable "compartment_ocid" {
  description = "OCI compartment for the network and database."
  type        = string
}

variable "oci_auth" {
  description = "OCI provider authentication method, such as APIKey or InstancePrincipal."
  type        = string
  default     = "APIKey"
}

variable "oci_config_profile" {
  description = "Optional OCI configuration profile for APIKey authentication."
  type        = string
  default     = null
}

variable "db_name" {
  description = "Autonomous Database name. FleetFlow objects are owned by FLEETFLOWUSER."
  type        = string
  default     = "LOGISTICSDB"

  validation {
    condition     = can(regex("^[A-Za-z][A-Za-z0-9]{0,13}$", var.db_name))
    error_message = "Use up to 14 alphanumeric characters starting with a letter."
  }
}

variable "db_admin_password" {
  description = "Autonomous Database ADMIN password. Supply through a protected input."
  type        = string
  sensitive   = true
}

variable "fleetflow_schema_password" {
  description = "Initial password for the FLEETFLOWUSER schema owner. Supply through a protected input."
  type        = string
  sensitive   = true
  ephemeral   = true
  default     = null
}

variable "compute_count" {
  description = "Autonomous Database ECPU count."
  type        = number
  default     = 4
}

variable "data_storage_size_in_gb" {
  description = "Initial Autonomous Database storage in GB."
  type        = number
  default     = 1024
}

variable "external_sources_config_file" {
  description = "Optional path to a JSON file that configures Oracle links to existing Azure SQL, MongoDB, and Databricks sources."
  type        = string
  default     = null
}

variable "bootstrap_oracle" {
  description = "Install the FleetFlow schema during apply using a temporary mTLS wallet."
  type        = bool
  default     = true
}

variable "seed_oracle_demo_data" {
  description = "Load transport fixtures and CSV reference rows into the demo schema."
  type        = bool
  default     = true
}

variable "FLEETFLOW_DDS_LOCAL_USERS" {
  description = "Comma-separated local operator end users initialized by ADMIN."
  type        = string
  default     = "operator1@mail.com,operator2@mail.com"

  validation {
    condition = length(split(",", var.FLEETFLOW_DDS_LOCAL_USERS)) == 2 && toset([
      for user in split(",", var.FLEETFLOW_DDS_LOCAL_USERS) : lower(trimspace(user))
    ]) == toset(["operator1@mail.com", "operator2@mail.com"])
    error_message = "FLEETFLOW_DDS_LOCAL_USERS must contain operator1@mail.com and operator2@mail.com exactly once."
  }
}

variable "DDS_LOCAL_USER_PASSWORD" {
  description = "Shared initial operator password. Also initializes unconfigured workload identities. Supply through a protected input."
  type        = string
  sensitive   = true
  ephemeral   = true
  nullable    = false

  validation {
    condition     = can(regex("^[!-~]+$", var.DDS_LOCAL_USER_PASSWORD)) && !strcontains(var.DDS_LOCAL_USER_PASSWORD, "\"") && !strcontains(var.DDS_LOCAL_USER_PASSWORD, "&")
    error_message = "DDS_LOCAL_USER_PASSWORD must use printable ASCII without spaces, double quotes, or ampersands."
  }
}

variable "routing_snapshot_file" {
  description = "Protected vector-free routing snapshot to restore after schema creation; set null to opt out."
  type        = string
  default     = null
}

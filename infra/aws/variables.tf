variable "region" { type = string }
variable "name" {
  type    = string
  default = "returns-desk"
}
variable "vpc_id" { type = string }
variable "public_subnets" { type = list(string) }
variable "private_subnets" { type = list(string) }
variable "certificate_arn" { type = string }
variable "image" { type = string }
variable "api_database_secret_arn" { type = string }
variable "worker_database_secret_arn" { type = string }
variable "courier_secrets_arn" { type = string }
variable "openai_secret_arn" {
  type    = string
  default = null
}
variable "redis_url" {
  type    = string
  default = ""
}

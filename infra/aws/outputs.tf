output "api_load_balancer" { value = aws_lb.app.dns_name }
output "database_endpoint" { value = aws_db_instance.data.address }
output "database_master_secret" { value = aws_db_instance.data.master_user_secret[0].secret_arn }
output "refund_queue_url" { value = aws_sqs_queue.refunds.url }
output "dead_letter_queue_url" { value = aws_sqs_queue.dead.url }
output "policy_bucket" { value = aws_s3_bucket.policies.id }
output "task_security_group" { value = aws_security_group.tasks.id }

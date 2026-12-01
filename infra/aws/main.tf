locals {
  queue_arns = [aws_sqs_queue.refunds.arn]
  api_secrets = concat([
    { name = "DATABASE_URL", valueFrom = var.api_database_secret_arn },
    { name = "COURIER_SECRETS", valueFrom = var.courier_secrets_arn },
  ], var.openai_secret_arn == null ? [] : [{ name = "OPENAI_API_KEY", valueFrom = var.openai_secret_arn }])
  worker_secrets = [{ name = "WORKER_DATABASE_URL", valueFrom = var.worker_database_secret_arn }]
}

resource "aws_sqs_queue" "dead" {
  name                      = "${var.name}-refunds-dead"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "refunds" {
  name                       = "${var.name}-refunds"
  visibility_timeout_seconds = 60
  sqs_managed_sse_enabled    = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dead.arn
    maxReceiveCount     = 3
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "dead" {
  queue_url = aws_sqs_queue.dead.id
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = local.queue_arns
  })
}

resource "aws_s3_bucket" "policies" {
  bucket_prefix = "${var.name}-policy-"
}

resource "aws_s3_bucket_public_access_block" "policies" {
  bucket                  = aws_s3_bucket.policies.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "policies" {
  bucket = aws_s3_bucket.policies.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_security_group" "lb" {
  name   = "${var.name}-lb"
  vpc_id = var.vpc_id
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  egress {
    from_port   = 3001
    to_port     = 3001
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "tasks" {
  name   = "${var.name}-tasks"
  vpc_id = var.vpc_id
  ingress {
    from_port       = 3001
    to_port         = 3001
    protocol        = "tcp"
    security_groups = [aws_security_group.lb.id]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "data" {
  name   = "${var.name}-data"
  vpc_id = var.vpc_id
  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.tasks.id]
  }
}

resource "aws_db_subnet_group" "data" {
  name       = var.name
  subnet_ids = var.private_subnets
}

resource "aws_db_instance" "data" {
  identifier                      = var.name
  engine                          = "postgres"
  engine_version                  = "16"
  instance_class                  = "db.t4g.micro"
  allocated_storage               = 20
  storage_encrypted               = true
  db_name                         = "returns"
  username                        = "returns_admin"
  manage_master_user_password     = true
  publicly_accessible             = false
  db_subnet_group_name            = aws_db_subnet_group.data.name
  vpc_security_group_ids          = [aws_security_group.data.id]
  backup_retention_period         = 7
  deletion_protection             = true
  final_snapshot_identifier       = "${var.name}-final"
  enabled_cloudwatch_logs_exports = ["postgresql"]
}

resource "aws_ecs_cluster" "app" {
  name = var.name
}

resource "aws_cloudwatch_log_group" "service" {
  for_each          = toset(["api", "worker"])
  name              = "/ecs/${var.name}/${each.key}"
  retention_in_days = 30
}

resource "aws_cloudwatch_metric_alarm" "dead_letters" {
  alarm_name          = "${var.name}-dead-letters"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.dead.name }
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
}

data "aws_iam_policy_document" "ecs" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "execution" {
  name               = "${var.name}-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "secrets" {
  role = aws_iam_role.execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["secretsmanager:GetSecretValue"]
      Resource = [for secret in concat(local.api_secrets, local.worker_secrets) : secret.valueFrom]
    }]
  })
}

resource "aws_iam_role" "worker" {
  name               = "${var.name}-worker"
  assume_role_policy = data.aws_iam_policy_document.ecs.json
}

resource "aws_iam_role_policy" "queue" {
  role = aws_iam_role.worker.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["sqs:SendMessage", "sqs:ReceiveMessage", "sqs:DeleteMessage"]
      Resource = local.queue_arns
    }]
  })
}

resource "aws_lb" "app" {
  name               = var.name
  load_balancer_type = "application"
  security_groups    = [aws_security_group.lb.id]
  subnets            = var.public_subnets
}

resource "aws_lb_target_group" "api" {
  name        = var.name
  vpc_id      = var.vpc_id
  protocol    = "HTTP"
  port        = 3001
  target_type = "ip"
  health_check { path = "/health" }
}

resource "aws_lb_listener" "api" {
  load_balancer_arn = aws_lb.app.arn
  port              = 443
  protocol          = "HTTPS"
  certificate_arn   = var.certificate_arn
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

resource "aws_ecs_task_definition" "service" {
  for_each                 = toset(["api", "worker"])
  family                   = "${var.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = each.key == "worker" ? aws_iam_role.worker.arn : null
  container_definitions = jsonencode([{
    name         = each.key
    image        = var.image
    essential    = true
    command      = ["node", "--import", "tsx", "apps/${each.key}/src/${each.key == "api" ? "server" : "main"}.ts"]
    portMappings = each.key == "api" ? [{ containerPort = 3001 }] : []
    environment = [
      { name = "SERVE_WEB", value = each.key == "api" ? "true" : "false" },
      { name = "DEMO_MODE", value = "false" },
      { name = "AWS_REGION", value = var.region },
      { name = "QUEUE_URL", value = aws_sqs_queue.refunds.url },
      { name = "REDIS_URL", value = each.key == "api" ? var.redis_url : "" },
    ]
    secrets = each.key == "api" ? tolist(local.api_secrets) : tolist(local.worker_secrets)
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.service[each.key].name
        awslogs-region        = var.region
        awslogs-stream-prefix = "service"
      }
    }
  }])
}

resource "aws_ecs_service" "service" {
  for_each        = aws_ecs_task_definition.service
  name            = each.key
  cluster         = aws_ecs_cluster.app.id
  task_definition = each.value.arn
  desired_count   = 1
  launch_type     = "FARGATE"
  network_configuration {
    subnets         = var.private_subnets
    security_groups = [aws_security_group.tasks.id]
  }
  dynamic "load_balancer" {
    for_each = each.key == "api" ? [1] : []
    content {
      target_group_arn = aws_lb_target_group.api.arn
      container_name   = "api"
      container_port   = 3001
    }
  }
  depends_on = [aws_lb_listener.api, aws_iam_role_policy.secrets, aws_iam_role_policy_attachment.execution]
}

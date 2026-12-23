#!/usr/bin/env bash
# Deploys the stack and the code. Run from anywhere: bash infra/deploy.sh
# First time, also pass the two required parameters:
#   SMTP_HEALTH_CHECK_ID=... TEAM_TOPIC_ARN=... bash infra/deploy.sh
# After the certificate for status.vaultspec.me is validated:
#   CERT_ARN=arn:aws:acm:... bash infra/deploy.sh
set -euo pipefail

export AWS_PROFILE="${AWS_PROFILE:-vaultspec}" AWS_REGION=ap-south-1
ACCOUNT=863102806903
cd "$(dirname "$0")/.."

[ "$(aws sts get-caller-identity --query Account --output text)" = "$ACCOUNT" ] || { echo "Signed in to the wrong AWS account" >&2; exit 1; }

node --test test/*.test.mjs

overrides=()
[ -n "${SMTP_HEALTH_CHECK_ID:-}" ] && overrides+=("SmtpHealthCheckId=$SMTP_HEALTH_CHECK_ID")
[ -n "${TEAM_TOPIC_ARN:-}" ] && overrides+=("TeamTopicArn=$TEAM_TOPIC_ARN")
[ -n "${CERT_ARN:-}" ] && overrides+=("CertificateArn=$CERT_ARN")

aws cloudformation deploy \
  --stack-name vaultspec-status \
  --template-file infra/template.yaml \
  --capabilities CAPABILITY_IAM \
  --tags project=vaultspec-status \
  --no-fail-on-empty-changeset \
  ${overrides[@]+--parameter-overrides "${overrides[@]}"}

rm -rf dist && mkdir -p dist
zip -qr dist/status.zip index.mjs package.json src -x '*.DS_Store'
aws lambda update-function-code --function-name vaultspec-status --zip-file fileb://dist/status.zip --query CodeSha256 --output text
aws lambda wait function-updated-v2 --function-name vaultspec-status

aws cloudformation describe-stacks --stack-name vaultspec-status --query 'Stacks[0].Outputs' --output table

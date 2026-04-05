#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/var/www/kyron-medical-oa"
ENV_DIR="/etc/kyron-medical"

echo "Updating packages..."
sudo apt update

echo "Installing Nginx, Certbot, and Node.js 20..."
sudo apt install -y nginx certbot python3-certbot-nginx curl
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

echo "Creating app and env directories..."
sudo mkdir -p "$APP_DIR"
sudo mkdir -p "$ENV_DIR"
sudo chown -R "$USER":"$USER" "$APP_DIR"

echo "Bootstrap complete."
echo
echo "Next steps:"
echo "1. Copy the app into $APP_DIR"
echo "2. Create $ENV_DIR/kyron-medical.env with DATABASE_URL and API keys"
echo "3. Apply db/schema.sql to your AWS RDS PostgreSQL database"
echo "4. Run: cd $APP_DIR && npm install && npm run db:seed"
echo "5. Install deploy/kyron-medical.service into /etc/systemd/system/"
echo "6. Install deploy/nginx-kyron-medical.conf into /etc/nginx/sites-available/"
echo "7. Run certbot for HTTPS after DNS is pointed to the EC2 Elastic IP"

@echo off
rem Start de app op deze pc. Open op een tablet in hetzelfde wifi: http://<ip-van-deze-pc>:8080
echo Energie Adviseur draait op http://localhost:8080  (Ctrl+C om te stoppen)
ipconfig | findstr /i "IPv4"
start "" http://localhost:8080
python server.py --port 8080

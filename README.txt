Kitsu Launcher
1. Register an app at portal.azure.com (personal Microsoft accounts only,
   "Allow public client flows" on). Put its Application (client) ID in config.json.
   Under Authentication, add the platform "Mobile and desktop applications" with
   the redirect URI http://localhost (sign-in fails without it).
2. Request Minecraft API approval: https://aka.ms/mce-reviewappid
3. npm install, then npm start to test, npm run dist to build the installer in dist/.
Data lives in %APPDATA%\KitsuLauncher. install.js is the old installer and is no longer used.

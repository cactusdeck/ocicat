[English](../../install/without-docker.md)

# Instalar sin Docker

Ejecutar Ocicat directamente en un servidor Linux, con Node en lugar de Docker, está soportado. Lo construyes desde el código fuente, lo ejecutas como servicio (systemd o PM2) y pones delante un proxy inverso para el https.

> **Qué se mide, y dónde:** el presupuesto de memoria (menos de 300 MB) y las pruebas de rendimiento se miden en la imagen publicada. Esta guía da al servidor los mismos ajustes que usa la imagen (las líneas de memoria del archivo de configuración de más abajo), pero en otro sistema las cifras pueden variar. Si no necesitas evitar Docker, la [instalación habitual](README.md) es más sencilla.

## Qué necesitas

1. **Un servidor Linux** con al menos **1 GB de memoria**.
2. **Node 22** (22.x; `node -v` dice `v22.…`), de tu distribución, de NodeSource o con un gestor de versiones. Trae Corepack, que instala el pnpm correcto.
3. **Git**, para obtener el código fuente.
4. **Un dominio** con un registro A que apunte al servidor, y los **puertos 80 y 443** abiertos, para el certificado https.
5. **Un proxy inverso**: Caddy (obtiene el certificado por sí solo) o Nginx (con Certbot).

## Obtener el código y construirlo

Como un usuario con `sudo`:

```sh
sudo git clone https://github.com/cactusdeck/ocicat.git /opt/ocicat
cd /opt/ocicat
sudo git checkout v1.0.0
sudo corepack enable
sudo pnpm install --frozen-lockfile
sudo pnpm --filter @ocicat/server --filter @ocicat/web build
```

Usa la etiqueta `v1.0.x` más reciente en lugar de `v1.0.0`. La primera vez, Corepack pregunta si descarga pnpm: responde que sí. La construcción deja el servidor en `apps/server/dist/` (`main.js` y el `cli.js` de `ocicat backup` y `ocicat restore`) y la interfaz web en `apps/web/dist/`.

## Un usuario y una carpeta de datos

Ocicat se ejecuta con un usuario propio, con sus datos en una carpeta que solo él puede leer:

```sh
sudo useradd --system --home-dir /var/lib/ocicat --shell /usr/sbin/nologin ocicat
sudo mkdir -p /var/lib/ocicat
sudo chown ocicat:ocicat /var/lib/ocicat
sudo chmod 700 /var/lib/ocicat
```

## El archivo de configuración

Crea `/etc/ocicat.env` (cambia el dominio por el tuyo):

```sh
NODE_ENV=production
OCICAT_PUBLIC_URL=https://board.example.com
OCICAT_DATA_DIR=/var/lib/ocicat
OCICAT_WEB_DIR=/opt/ocicat/apps/web/dist
PORT=3000
OCICAT_TRUST_PROXY=1
MALLOC_ARENA_MAX=2
MALLOC_MMAP_THRESHOLD_=65536
NODE_OPTIONS=--max-old-space-size=512
```

Y haz que solo puedan leerlo root y el usuario de Ocicat (más adelante van aquí contraseñas del correo o de la base de datos):

```sh
sudo chown root:ocicat /etc/ocicat.env
sudo chmod 640 /etc/ocicat.env
```

- `OCICAT_PUBLIC_URL` es la dirección https que abre la gente; `OCICAT_TRUST_PROXY=1` hace que Ocicat tome la dirección del visitante del proxy que tiene delante.
- Las tres últimas líneas son los ajustes de memoria de la imagen: menos zonas del asignador de memoria y un tope para el montón de Node.
- Cualquier otro ajuste (correo, PostgreSQL, S3, entrar con Google o GitHub) va en este mismo archivo: mira [Configuración](configuration.md). Para PostgreSQL, mira [PostgreSQL](postgresql.md).

Ocicat escucha en todas las direcciones del servidor en `PORT`: deja pasar por el cortafuegos solo el 80 y el 443, para que la gente llegue a través del proxy.

## Ejecutarlo como servicio

### Con systemd

Crea `/etc/systemd/system/ocicat.service`:

```ini
[Unit]
Description=Ocicat
After=network-online.target
Wants=network-online.target

[Service]
User=ocicat
Group=ocicat
WorkingDirectory=/opt/ocicat
EnvironmentFile=/etc/ocicat.env
ExecStart=/usr/bin/node apps/server/dist/main.js
Restart=on-failure
TimeoutStopSec=15

[Install]
WantedBy=multi-user.target
```

Si `which node` dice otra ruta que `/usr/bin/node`, usa esa en `ExecStart`. Después:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now ocicat
journalctl -u ocicat -n 20
```

El registro muestra `Ocicat 1.0.0 listening on port 3000` y el **enlace de configuración** (`To set up Ocicat, open: https://…/setup?token=…`). Ábrelo cuando el proxy de más abajo ya funcione. Se genera un enlace nuevo en cada arranque hasta que Ocicat queda configurado.

### Con PM2

Si ya usas PM2, crea `/opt/ocicat/ecosystem.config.cjs` con los mismos valores que `/etc/ocicat.env`:

```js
module.exports = {
	apps: [
		{
			name: "ocicat",
			script: "apps/server/dist/main.js",
			cwd: "/opt/ocicat",
			kill_timeout: 15000,
			env: {
				NODE_ENV: "production",
				OCICAT_PUBLIC_URL: "https://board.example.com",
				OCICAT_DATA_DIR: "/var/lib/ocicat",
				OCICAT_WEB_DIR: "/opt/ocicat/apps/web/dist",
				PORT: "3000",
				OCICAT_TRUST_PROXY: "1",
				MALLOC_ARENA_MAX: "2",
				MALLOC_MMAP_THRESHOLD_: "65536",
				NODE_OPTIONS: "--max-old-space-size=512",
			},
		},
	],
};
```

Arráncalo con el usuario de Ocicat (`sudo -u ocicat pm2 start /opt/ocicat/ecosystem.config.cjs`), y después `pm2 save` y `pm2 startup` para que vuelva tras un reinicio. `pm2 logs ocicat` muestra el enlace de configuración.

**Un solo proceso.** No uses el modo clúster de PM2 ni varias instancias: una carpeta de datos (o una base de datos PostgreSQL) pertenece a un único Ocicat en marcha.

## https con un proxy inverso

### Caddy

Caddy obtiene y renueva el certificado por sí solo. En `/etc/caddy/Caddyfile`:

```
board.example.com {
	@compress not path /mcp* /api/* /oauth/*
	encode @compress zstd gzip
	reverse_proxy 127.0.0.1:3000
}
```

Después, `sudo systemctl reload caddy`. La línea de compresión deja fuera la API, las páginas de inicio de sesión y el flujo del MCP, como hace la instalación con Docker.

### Nginx

Con un certificado de Certbot (`sudo certbot certonly --nginx -d board.example.com`), en un archivo de `/etc/nginx/conf.d/`:

```nginx
map $http_upgrade $connection_upgrade {
	default upgrade;
	"" close;
}

server {
	listen 80;
	server_name board.example.com;
	return 301 https://$host$request_uri;
}

server {
	listen 443 ssl;
	http2 on;
	server_name board.example.com;
	ssl_certificate /etc/letsencrypt/live/board.example.com/fullchain.pem;
	ssl_certificate_key /etc/letsencrypt/live/board.example.com/privkey.pem;
	add_header Strict-Transport-Security "max-age=31536000" always;
	client_max_body_size 30m;

	location / {
		proxy_pass http://127.0.0.1:3000;
		proxy_http_version 1.1;
		proxy_set_header Host $host;
		proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto https;
		proxy_set_header Upgrade $http_upgrade;
		proxy_set_header Connection $connection_upgrade;
		proxy_buffering off;
		proxy_read_timeout 1h;
	}
}
```

Después, `sudo nginx -t && sudo systemctl reload nginx`. Las líneas de `Upgrade` llevan las actualizaciones en vivo (WebSocket), `proxy_buffering off` deja pasar el flujo del MCP sin retener sus eventos, y `client_max_body_size` admite adjuntos e importaciones de hasta 25 MB.

Compruébalo desde el servidor y desde fuera:

```sh
curl -s http://127.0.0.1:3000/api/v1/health
curl -s https://board.example.com/api/v1/health
```

Los dos responden `{"ok":true,"database":"sqlite"}` (o `postgres`). Después abre el enlace de configuración y sigue con [Primer ingreso](README.md#primer-ingreso).

## Copias de seguridad

Los comandos `ocicat backup` y `ocicat restore` son `apps/server/dist/cli.js`; leen el mismo archivo de configuración. Una copia, con el usuario de Ocicat:

```sh
sudo -u ocicat sh -c 'set -a; . /etc/ocicat.env; set +a; exec node /opt/ocicat/apps/server/dist/cli.js backup'
```

Deja la copia en `/var/lib/ocicat/backups/<sello>`. Una diaria a las 3:00, en el crontab de root (`sudo crontab -e`):

```sh
0 3 * * * sudo -u ocicat sh -c 'set -a; . /etc/ocicat.env; set +a; exec node /opt/ocicat/apps/server/dist/cli.js backup' >> /var/log/ocicat-backup.log 2>&1
```

Qué guarda una copia, cómo sacarla del servidor y cómo restaurarla es igual que con Docker: mira [Copias y actualizaciones](backups-and-upgrades.md). La restauración se hace con Ocicat detenido (`sudo systemctl stop ocicat`), con `restore /var/lib/ocicat/backups/<sello>` en lugar de `backup` en el comando de arriba, y después `sudo systemctl start ocicat`.

## Actualizar

Haz antes una copia; después obtén la versión nueva, constrúyela y reinicia:

```sh
cd /opt/ocicat
sudo git fetch --tags
sudo git checkout v1.0.1
sudo pnpm install --frozen-lockfile
sudo pnpm --filter @ocicat/server --filter @ocicat/web build
sudo systemctl restart ocicat
```

(Con PM2, `sudo -u ocicat pm2 restart ocicat` en lugar de la última línea.) Ocicat aplica los cambios de la base de datos al arrancar y guarda una copia de la base antes de cada uno, como en [Actualizar](backups-and-upgrades.md#actualizar). Pasar a la 1.1 es un cambio que haces tú, con sus notas a mano: mira [Pasar de la 1.0 a la 1.1](backups-and-upgrades.md#pasar-de-la-10-a-la-11).

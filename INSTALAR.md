# Cámaras Tapo TV: instalación en tu LG

Instalador: el archivo `.ipk` de la última versión (pestaña **Releases** del repositorio). Necesitas unos 15 minutos, y la TV y el ordenador en la misma red.

## 1. En el móvil (app Tapo)
Ve a **Yo > Servicios de terceros** y activa **Compatibilidad con terceros**. Sin esto, muchas cámaras rechazan la conexión.

## 2. En la TV
1. Crea una cuenta gratuita en https://webostv.developer.lge.com
2. En la tienda de apps de la TV, instala **Developer Mode** y entra con esa cuenta.
3. Activa **Dev Mode Status**. La TV se reinicia.
4. Abre otra vez Developer Mode y activa **Key Server**. Deja esa pantalla abierta: muestra la **IP** y la **Passphrase**.

## 3. En el ordenador
**Opción A, con ventanas:**
1. Descarga **webOS Dev Manager** (gratuito): https://github.com/webosbrew/dev-manager-desktop/releases
2. Pulsa **Add device**, elige Developer Mode y escribe la IP y la Passphrase de la TV.
3. En **Apps**, pulsa **Install** y elige el archivo `.ipk`.

**Opción B, por terminal** (necesita Node.js):
```bash
npm install -g @webos-tools/cli
ares-setup-device --add lgtv -i "host=IP_DE_TU_TV" -i "port=9922" -i "username=prisoner"
ares-novacom --getkey -d lgtv        # te pide la Passphrase de la TV
ares-install -d lgtv com.micasa.camarastv_*.ipk
```

## 4. Abrir la app
Abre **Cámaras Tapo TV** e inicia sesión con tu cuenta de Tapo. Solo hace falta la primera vez.

## Mando
| Tecla | Qué hace |
|---|---|
| Flechas y OK | Elegir una cámara. En Inicio se ven todas en directo |
| Cualquiera, en reposo | Con la pantalla oscurecida en Inicio, la primera tecla solo la despierta (1 a 9 abren su cámara) |
| 1 a 9 | Abrir esa cámara |
| ◀ ▶ o CH+ / CH− | Viendo una cámara: pasar a la siguiente o la anterior |
| OK | Viendo una cámara: mostrar los controles |
| Verde | Sonido sí o no |
| Azul | Mover la cámara con las flechas (si es giratoria) |
| Atrás | Volver |

## Si algo falla
- **La app desaparece de la TV:** el modo desarrollador de LG caduca. Abre Developer Mode de vez en cuando y pulsa **Extend**.
- **Te pide un código y no llega a la app Tapo:** pulsa **No me llega: enviar el código por correo** y revisa el spam.
- **«No está en esta red» o «está en otra red»:** la TV y la cámara deben usar el mismo router (no la red de invitados). Luego: **Yo > Buscar cámaras otra vez**.
- **La cámara no acepta tu cuenta:** repite el paso 1 y reinicia la cámara. Si las cámaras están **compartidas contigo**, solo aceptan la contraseña del dueño: inicia sesión en la TV con la cuenta del dueño.
- **Sigue sin verse:** crea una «Cuenta de cámara» en la app Tapo (Ajustes de la cámara > Ajustes avanzados) y escríbela en la TV, en **Yo > (tu cámara)**.

## Privacidad
La contraseña se envía solo a TP-Link. En la TV queda la sesión y un resumen cifrado de la contraseña, que las cámaras piden para dar vídeo. **Yo > Cerrar sesión** lo borra.

App no oficial, sin relación con TP-Link. Protocolo documentado por los proyectos libres go2rtc, pytapo, tapo-v4-protocol y tplink-cloud-api.

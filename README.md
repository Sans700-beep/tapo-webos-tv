# Cámaras Tapo TV para LG webOS

App **no oficial** para ver cámaras TP-Link Tapo en un televisor LG con webOS (2022 o posterior). Inicias sesión con tu cuenta de Tapo, aparecen tus cámaras y las manejas con el mando de la TV.

> Proyecto independiente, sin relación con TP-Link ni con LG. "Tapo" y "TP-Link" son marcas de sus dueños. Úsalo bajo tu responsabilidad: un cambio de TP-Link puede dejarlo sin funcionar.

## Qué hace
- **Inicio de sesión con tu cuenta Tapo**, incluida la verificación en dos pasos (código por la app Tapo o por correo).
- **Lista automática de tus cámaras** y búsqueda en la red local.
- **Todas las cámaras en directo a la vez** en Inicio (hasta 8, en calidad baja), y a pantalla completa en HD con OK. En las TV sin WebCodecs (webOS 22) solo emite la tarjeta en la que te detienes.
- **Pantalla siempre encendida, cuidando el panel.** Mientras hay cámaras en directo se evita el protector de pantalla de LG (con una llamada no documentada, que puede no existir en todas las versiones de webOS). A los 3 minutos sin tocar el mando entra el modo reposo: fondo negro, menos brillo y la imagen se desplaza muy despacio. Reduce el riesgo de quemado en OLED, pero no lo elimina.
- **Controles:** sonido, calidad HD/SD, modo privacidad, giro de cámaras motorizadas y posiciones guardadas.
- **Mando:** teclas 1 a 9 para abrir una cámara, ◀ ▶ o CH+/CH− para cambiar de cámara.
- **Sin ordenador encendido:** un pequeño servicio en Node.js corre dentro de la propia TV.
- **Modo alternativo por RTSP** con la "cuenta de cámara" de la app Tapo, si una cámara no acepta la contraseña de la cuenta.

## Requisitos
- TV LG con webOS 22 o posterior, con **Developer Mode** activado.
- Cámaras Tapo con alimentación por cable, en la **misma red** que la TV.
- En la app Tapo: **Yo > Servicios de terceros > Compatibilidad con terceros** activado.
- Si las cámaras están compartidas contigo, inicia sesión con la cuenta del **dueño**: las cámaras solo aceptan su contraseña.

## Instalación
Descarga el `.ipk` de la pestaña **Releases** y sigue [INSTALAR.md](INSTALAR.md).

## Compilar y probar
Solo hace falta Python 3 para empaquetar y Node.js para las pruebas.

```bash
python3 build.py        # genera com.micasa.camarastv_<versión>_all.ipk
node test/run.js        # pruebas con una nube y cámaras simuladas
node test/dev.js        # vista previa en el navegador: http://localhost:4800
```

## Estructura
| Carpeta | Contenido |
|---|---|
| `app/` | Interfaz web para la TV (HTML, CSS y JavaScript sin dependencias) |
| `service/` | Servicio JS de webOS: nube de TP-Link, búsqueda en la red, control de cámaras y vídeo (MPEG-TS a MP4 fragmentado) |
| `test/` | Simuladores de la nube y de las cámaras, y pruebas automáticas |
| `assets/` | Fuentes de los iconos |

## Privacidad
La contraseña se envía solo a los servidores de TP-Link (`*.tplinkcloud.com`). En la TV se guardan la sesión y un resumen cifrado de la contraseña, que las cámaras piden para dar vídeo. **Yo > Cerrar sesión** lo borra todo.

## Limitaciones
- No incluye hablar por la cámara ni ver grabaciones.
- Enchufes, bombillas y otros aparatos solo se listan.
- Las cámaras tienen que estar en la misma red que la TV.
- El modo desarrollador de LG caduca: abre Developer Mode y pulsa **Extend** de vez en cuando.

## Créditos
El protocolo de las cámaras y de la nube lo han documentado proyectos libres como [go2rtc](https://github.com/AlexxIT/go2rtc), [pytapo](https://github.com/JurajNyiri/pytapo) y [tplink-cloud-api](https://github.com/piekstra/tplink-cloud-api). Este proyecto no copia su código.

## Licencia
[MIT](LICENSE)

# Devices

Use Devices to preview a website in Playwright WebKit with an iPhone viewport, user agent, touch input, and pixel density. The browser runs on the environment that hosts the thread, so a development URL such as `http://localhost:5173` resolves there.

## Open a website

Open **Device** from the thread panel on web or desktop. On mobile, open **Devices** above the composer or from the thread actions. Enter the full HTTP or HTTPS URL and choose an iPhone model.

Tap or click the website preview to interact, then use the input below the preview to enter text. The toolbar offers rotation, dark mode, reduced motion, and reload. **Close website** releases the session. Switch threads or close the panel to pause viewing. Idle sessions close after five minutes.

## Install WebKit on the environment

Run the install on the machine hosting T3 Code. For this T3 Code version:

```sh
npx playwright-core@1.64.1 install webkit
```

On supported Linux distributions, install required system libraries if needed:

```sh
npx playwright-core@1.64.1 install-deps webkit
```

Run the browser install under the same account that runs T3 Code, or use the same `PLAYWRIGHT_BROWSERS_PATH` in the install and server environments.

## Agent access

Enable **Agents can use device previews** in Devices settings on web or desktop, or **Agent device preview access** in the mobile server settings. New agent sessions can use `device_list`, `device_open`, `device_act`, `device_snapshot`, and `device_screenshot`. Agent and client commands share the website session for that thread.

The preview uses web pages. Testing native iOS or Android apps requires the platform's development tools.

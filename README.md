# MyWhoosh and Blocks to Garmin Connect sync

[English](#english) · [Русский](#русский)

![Extension popup](docs/popup.png)

## English

Chrome extension that uploads your new [MyWhoosh](https://mywhoosh.com) and [Blocks](https://blocks.zone) rides to Garmin Connect in one click and keeps their names.

### Install

1. Download or clone this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the `browser-extension` folder.

### Use

Click the extension icon and choose **MyWhoosh → Garmin** or **Blocks → Garmin**. If a sign-in tab opens, sign in: the upload continues by itself.

From Blocks, only rides from its trainer player over the last 30 days are uploaded.

### Avoid duplicates

Garmin Connect passes uploaded rides on to Strava and intervals.icu if you have linked them. Turn off sending rides there directly:

- **Blocks:** in Connections, switch off rides *to* Strava and *to* intervals.icu. Leave rides *from* them on.
- **MyWhoosh:** disconnect intervals.icu. Strava can stay.

### Troubleshooting

- **not named in Strava:** the ride has not reached Strava yet, or you are signed out there. Sign in and click **Blocks → Garmin** again within 7 days.
- **not named in Garmin:** the ride is uploaded, but you need to rename it by hand.
- **Anything else:** the arrow at the bottom of the popup opens **Copy logs** and **Clear Cache**, which resets sign-in and upload history.

## Русский

Расширение для Chrome, которое одним нажатием загружает новые заезды из [MyWhoosh](https://mywhoosh.com) и [Blocks](https://blocks.zone) в Garmin Connect и сохраняет их названия.

### Установка

1. Скачайте или клонируйте этот репозиторий.
2. Откройте `chrome://extensions` и включите **Режим разработчика**.
3. Нажмите **Загрузить распакованное расширение** и выберите папку `browser-extension`.

### Использование

Нажмите на значок расширения и выберите **MyWhoosh → Garmin** или **Blocks → Garmin**. Если откроется вкладка входа, войдите в аккаунт: загрузка продолжится сама.

Из Blocks загружаются только заезды из его плеера для станка за последние 30 дней.

### Как избежать дублей

Garmin Connect сам передаёт загруженные заезды в Strava и intervals.icu, если они к нему подключены. Поэтому прямую отправку туда нужно выключить:

- **Blocks:** в разделе «Подключения» выключите заезды *в* Strava и *в* intervals.icu. Заезды *из* них оставьте включёнными.
- **MyWhoosh:** отключите intervals.icu. Strava можно оставить.

### Если что-то не так

- **not named in Strava:** заезд ещё не дошёл до Strava, или вы там не вошли в аккаунт. Войдите и в течение 7 дней снова нажмите **Blocks → Garmin**.
- **not named in Garmin:** заезд загружен, но переименовать его нужно вручную.
- **Другое:** стрелка внизу окна открывает **Copy logs** (скопировать логи) и **Clear Cache** (сбросить вход и историю загрузок).

# MyWhoosh and blocks.zone to Garmin Connect sync

[English](#english) · [Русский](#русский)

![Chrome extension popup with the MyWhoosh to Garmin and Blocks to Garmin buttons](docs/popup.png)

## English

Chrome extension that uploads your new indoor rides from [MyWhoosh](https://mywhoosh.com) and [Blocks (blocks.zone)](https://blocks.zone) to Garmin Connect in one click and keeps their names.

- Uses the accounts you are signed in to in Chrome: no Python, server or passwords to set up.
- Uploads the original FIT files and only the rides it has not uploaded yet.
- Names Blocks rides in Strava too, once Garmin passes them on.

### Install

Requires Chrome 140 or newer.

1. Download or clone this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the `browser-extension` folder.

### Upload MyWhoosh or Blocks rides to Garmin Connect

Click the extension icon and choose **MyWhoosh → Garmin** or **Blocks → Garmin**. If a sign-in tab opens, sign in: the upload continues by itself.

From Blocks, only rides from its trainer player over the last 30 days are uploaded.

### Avoid duplicates in Strava and intervals.icu

Garmin Connect passes uploaded rides on to Strava and intervals.icu if you have linked them. Turn off sending rides there directly:

- **Blocks:** in Connections, switch off rides *to* Strava and *to* intervals.icu. Leave rides *from* them on.
- **MyWhoosh:** disconnect intervals.icu. Strava can stay.

### Troubleshooting

- **not named in Strava:** the ride has not reached Strava yet, or you are signed out there. Sign in and click **Blocks → Garmin** again within 7 days.
- **not named in Garmin:** the ride is uploaded, but you need to rename it by hand.
- **Anything else:** the arrow at the bottom of the popup opens **Copy logs** and **Clear Cache**, which resets sign-in and upload history.

## Русский

Расширение для Chrome, которое одним нажатием загружает новые заезды на станке из [MyWhoosh](https://mywhoosh.com) и [Blocks (blocks.zone)](https://blocks.zone) в Garmin Connect и сохраняет их названия.

- Работает через аккаунты, в которые вы уже вошли в Chrome: не нужны ни Python, ни сервер, ни ввод паролей в настройках.
- Загружает исходные файлы FIT и только те заезды, которые ещё не загружало.
- Заезды из Blocks называет и в Strava, когда Garmin их туда передаст.

### Установка

Нужен Chrome 140 или новее.

1. Скачайте или клонируйте этот репозиторий.
2. Откройте `chrome://extensions` и включите **Режим разработчика**.
3. Нажмите **Загрузить распакованное расширение** и выберите папку `browser-extension`.

### Как загрузить заезды из MyWhoosh и Blocks в Garmin Connect

Нажмите на значок расширения и выберите **MyWhoosh → Garmin** или **Blocks → Garmin**. Если откроется вкладка входа, войдите в аккаунт: загрузка продолжится сама.

Из Blocks загружаются только заезды из его плеера для станка за последние 30 дней.

### Как избежать дублей в Strava и intervals.icu

Garmin Connect сам передаёт загруженные заезды в Strava и intervals.icu, если они к нему подключены. Поэтому прямую отправку туда нужно выключить:

- **Blocks:** в разделе «Подключения» выключите заезды *в* Strava и *в* intervals.icu. Заезды *из* них оставьте включёнными.
- **MyWhoosh:** отключите intervals.icu. Strava можно оставить.

### Если что-то не так

- **not named in Strava:** заезд ещё не дошёл до Strava, или вы там не вошли в аккаунт. Войдите и в течение 7 дней снова нажмите **Blocks → Garmin**.
- **not named in Garmin:** заезд загружен, но переименовать его нужно вручную.
- **Другое:** стрелка внизу окна открывает **Copy logs** (скопировать логи) и **Clear Cache** (сбросить вход и историю загрузок).

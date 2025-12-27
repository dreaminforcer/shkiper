# ШКИПЕР (Render + NeonDB)

Это серверная версия страницы «ШКИПЕР»: данные хранятся в Neon Postgres, есть авторизация пользователей и аудит-лог (история изменений).

## Стек
- Node.js + Express
- Neon Postgres (DATABASE_URL)
- JWT в httpOnly cookie
- Audit log в таблице `audit_log`
- Frontend: статическая страница (Tailwind CDN + Chart.js) в `public/`

## Локальный запуск
1) Установить зависимости:
```bash
npm install
```

2) Создать `.env` (пример ниже) и выставить переменные окружения.
3) Применить схему БД:
```bash
npm run migrate
```

4) Запуск:
```bash
npm start
```

Открой `http://localhost:10000`

### Пример `.env`
```bash
DATABASE_URL="postgresql://USER:PASSWORD@HOST/DB?sslmode=require"
JWT_SECRET="change-me-please"
ALLOW_SIGNUP="true"
NODE_ENV="development"
PORT="10000"
```

## Deploy на Render (рекомендуемый путь)
1) Создай базу в Neon и возьми connection string для Node.js (в нём обычно есть `sslmode=require`).
2) Запушь этот репозиторий в GitHub.
3) В Render создай **Web Service** и подключи репо.
   - Build Command: `npm install`
   - Start Command: `npm start`
4) В Render добавь environment variables:
   - `DATABASE_URL` (из Neon)
   - `JWT_SECRET` (случайная длинная строка)
   - `ALLOW_SIGNUP` = `true` (если хочешь self-signup)
   - `NODE_ENV` = `production`
5) В Render задай **Pre-deploy command**: `npm run migrate` (создаст таблицы).

Готово: сервис сам отдаёт UI и API на одном домене.

## Примечания по безопасности
- Пароли хэшируются `bcrypt`.
- JWT хранится в httpOnly cookie; в production cookie помечается `Secure` (требуется HTTPS).

## Supervisor (read-only доступ)
- Любой пользователь может запросить read-only доступ к данным другого пользователя (по email).
- Владелец данных должен подтвердить запрос.
- У каждого владельца данных может быть только один активный supervisor (pending/approved) в один момент времени.
- Supervisor может просматривать записи/задачи/аудит владельца (через переключатель **Просмотр**), но не может менять их.


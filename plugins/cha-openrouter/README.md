# OpenRouter

Отдельная вкладка OpenRouter в окне выбора модели BB.

[Открыть страницу витрины](https://racercha.github.io/CHA-bb/p/cha-openrouter/) · [Весь каталог](../../README.md)

![Поиск Gemini в каталоге OpenRouter внутри BB.](../../docs/img/cha-openrouter.webp)

Поиск Gemini в каталоге OpenRouter внутри BB.

## Как пользоваться

Подключите аккаунт OpenRouter в Pi и откройте выбор модели в чате. Вкладка позволяет искать по каталогу OpenRouter и запускать диалог через выбранную модель.

## Установка

Нужны провайдер Pi и ваше подключение OpenRouter. Для общего оформления окна установите Панель лимитов.

Из корня клонированного репозитория выполните

```sh
cd plugins/cha-openrouter
npm install
bb plugin build .
bb plugin install .
```


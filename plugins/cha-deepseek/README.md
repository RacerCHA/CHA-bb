# DeepSeek

Прямой выбор моделей DeepSeek в чате BB через подключение Pi.

[Открыть страницу витрины](https://racercha.github.io/CHA-bb/p/cha-deepseek/) · [Весь каталог](../../README.md)

![Список моделей во вкладке DeepSeek.](../../docs/img/cha-deepseek.webp)

Список моделей во вкладке DeepSeek.

## Как пользоваться

Откройте список провайдеров и перейдите в DeepSeek. Выберите модель из каталога этого подключения и продолжите диалог в треде.

## Установка

Нужны провайдер Pi и ваш аккаунт DeepSeek. Для общего оформления окна установите Панель лимитов.

Из корня клонированного репозитория выполните

```sh
cd plugins/cha-deepseek
npm install
bb plugin build .
bb plugin install .
```


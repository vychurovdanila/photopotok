# --- Dockerfile бэкенда (FastAPI + uvicorn) ---
# Базовый образ: slim-вариант Python 3.11.
FROM python:3.11-slim

# Не писать .pyc, не буферизовать stdout/stderr (логи сразу в Portainer).
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# Сначала зависимости — слой кэшируется, пока requirements.txt не меняется.
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Затем код приложения.
COPY . .

# Порт uvicorn (совпадает с docker-compose).
EXPOSE 8000

# Запуск ASGI-приложения. --host 0.0.0.0 обязателен внутри контейнера.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]

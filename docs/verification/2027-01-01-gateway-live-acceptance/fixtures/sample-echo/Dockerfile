FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
WORKDIR /app
COPY server.py /app/server.py
RUN chmod 755 /app/server.py && chmod 644 /app/server.py
ENTRYPOINT ["python3", "/app/server.py"]

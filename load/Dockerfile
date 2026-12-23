# The load test as a container: no mounts, network only. Configuration comes from -e variables.
#   docker build -t leetkob-load load
#   docker run --rm -e BASE_URL=… -e TA_USERNAME=… -e TA_PASSWORD=… -e CLASS_ID=… \
#     -e STUDENT_PREFIX=loadstudent -e STUDENT_PASSWORD=… -e OPS_USER=… -e OPS_PASSWORD=… leetkob-load
FROM node:22-alpine
WORKDIR /load
COPY loadtest.mjs .
USER node
CMD ["node", "loadtest.mjs"]

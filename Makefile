###############################
# Common defaults/definitions #
###############################

# Checks two given strings for equality.
eq = $(if $(or $(1),$(2)),$(and $(findstring $(1),$(2)),\
                                $(findstring $(2),$(1))),1)




###########
# Aliases #
###########

down: docker.down


up: docker.up






###################
# Docker commands #
###################

# Stop Docker Compose environment and remove all related containers.
#
# Usage:
#	make docker.down

docker.down:
	-docker compose down --rmi=local -v


# Run Docker Compose environment.
#
# Usage:
#	make docker.up [( [background=no]
#	                | background=yes [log=(no|yes)] )]

docker.up: docker.down
	docker compose up --build \
		$(if $(call eq,$(background),yes),-d,--abort-on-container-failure)
ifeq ($(background),yes)
ifeq ($(log),yes)
	docker compose logs -f
endif
endif




###########
# Testing #
###########

# Run end-to-end tests against a running stack (`make up background=yes`).
#
# Usage:
#	make test [api=http://localhost:3000/graphql]

test:
	API_URL=$(or $(api),http://localhost:3000/graphql) npm test




##################
# .PHONY section #
##################

.PHONY: down up test \
        docker.down docker.up

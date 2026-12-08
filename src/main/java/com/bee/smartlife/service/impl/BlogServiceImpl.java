package com.bee.smartlife.service.impl;

import cn.hutool.core.bean.BeanUtil;
import cn.hutool.core.util.StrUtil;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.bee.smartlife.dto.Result;
import com.bee.smartlife.dto.ScrollResult;
import com.bee.smartlife.dto.UserDTO;
import com.bee.smartlife.entity.Blog;
import com.bee.smartlife.entity.Follow;
import com.bee.smartlife.entity.User;
import com.bee.smartlife.mapper.BlogMapper;
import com.bee.smartlife.service.IBlogService;
import com.baomidou.mybatisplus.spring.service.impl.ServiceImpl;
import com.bee.smartlife.service.IFollowService;
import com.bee.smartlife.service.IUserService;
import com.bee.smartlife.utils.SystemConstants;
import com.bee.smartlife.utils.UserHolder;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ZSetOperations;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import jakarta.annotation.Resource;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import static com.bee.smartlife.utils.RedisConstants.BLOG_LIKED_KEY;
import static com.bee.smartlife.utils.RedisConstants.FEED_KEY;

/**
 * <p>
 *  服务实现类
 * </p>
 *
 * @author beemines
 * @since 2021-12-22
 */
@Service
public class BlogServiceImpl extends ServiceImpl<BlogMapper, Blog> implements IBlogService {

    @Resource
    private IUserService userService;
    @Resource
    private StringRedisTemplate stringRedisTemplate;
    @Resource
    private IFollowService iFollowService;
    @Resource
    private JdbcTemplate jdbc;


    @Override
    public Result queryHotBlog(Integer current) {
        // 根据用户查询
        Page<Blog> page = query()
                .orderByDesc("liked")
                .orderByAsc("id")
                .page(new Page<>(current, SystemConstants.MAX_PAGE_SIZE));
        // 获取当前页数据
        List<Blog> records = page.getRecords();
        // 查询用户
        records.forEach(blog ->{
            this.queryBlogUser(blog);
            this.isBlogLiked(blog);
        });
        return Result.ok(records);
    }

    @Override
    public Result likeBlog(Long id) {
        // 1.获取登录用户
        Long userId = UserHolder.getUser().getId();
        // 2.判断当前登录用户是否已经点赞
        String key = BLOG_LIKED_KEY + id;
        Double score = stringRedisTemplate.opsForZSet().score(key, userId.toString());
        if(score == null){
            // 3.如果未点赞，可以点赞
            // 3.1数据库点赞数+1
            boolean isSuccess = update().setSql("liked = liked + 1").eq("id", id).update();
            // 3.2保存用户到Redis的set集合 zadd key value score
            if(isSuccess){
                stringRedisTemplate.opsForZSet().add(key, userId.toString(),System.currentTimeMillis());
            }
        }else{
            // 4.如果已点赞，取消点赞（带 liked > 0 保护，避免 UNSIGNED 减到负数；即使库内已为 0 也清理 Redis 脏记录）
            update().setSql("liked = liked - 1").eq("id", id).gt("liked", 0).update();
            stringRedisTemplate.opsForZSet().remove(key, userId.toString());
        }
        return Result.ok();
    }

    @Override
    public Result queryBlogLikes(Long id) {
        String key = BLOG_LIKED_KEY + id;
        // 1.查询最新 top5 点赞用户 zrevrange key 0 4
        Set<String> top5 = stringRedisTemplate.opsForZSet().reverseRange(key, 0, 4);
        if(top5 == null || top5.isEmpty()){
            // 不存在，返回一个空列表
            return Result.ok(Collections.emptyList());
        }
        // 2.解析出其中的用户id
        List<Long> ids = top5.stream().map(Long::valueOf).collect(Collectors.toList());
        String idStr = StrUtil.join(",", ids);
        // 3.根据用户id查询用户
        List<UserDTO> userDTOS = userService.query()
                .in("id", ids).last("ORDER BY FIELD(id,"+idStr+")").list()
                .stream()
                .map(user -> BeanUtil.copyProperties(user, UserDTO.class))
                .collect(Collectors.toList());
        // 4.返回
        return Result.ok(userDTOS);
    }

    @Override
    public Result saveBlog(Blog blog) {
        if (blog == null) {
            return Result.fail("笔记内容不能为空");
        }
        if (StrUtil.isBlank(blog.getTitle())) {
            return Result.fail("请填写笔记标题");
        }
        if (StrUtil.isBlank(blog.getContent())) {
            return Result.fail("请填写笔记正文");
        }
        if (blog.getShopId() == null) {
            return Result.fail("请选择关联商户");
        }
        Boolean shopExists = jdbc.queryForObject(
                "SELECT EXISTS(SELECT 1 FROM tb_shop WHERE id = ?)", Boolean.class, blog.getShopId());
        if (!Boolean.TRUE.equals(shopExists)) {
            return Result.fail("关联商户不存在");
        }
        if (blog.getImages() == null) {
            blog.setImages("");
        }
        if (blog.getLiked() == null) {
            blog.setLiked(0);
        }
        if (blog.getComments() == null) {
            blog.setComments(0);
        }
        // 1.获取登录用户
        UserDTO user = UserHolder.getUser();
        blog.setUserId(user.getId());
        // 2.保存探店笔记
        boolean isSuccess = save(blog);
        if(!isSuccess){
            return Result.fail("新增笔记失败！");
        }
        // 3.查询笔记作者的所有粉丝 select * from tb_follow where follow_user_id = ?
        List<Follow> follows = iFollowService.query().eq("follow_user_id", user.getId()).list();
        // 4.推送笔记id给所有粉丝
        for (Follow follow : follows) {
            // 4.1获取粉丝id
            Long userId = follow.getUserId();
            // 4.2推送
            String key = FEED_KEY + userId;
            stringRedisTemplate.opsForZSet().add(key,blog.getId().toString(),System.currentTimeMillis());

        }
        // 5.返回id
        return Result.ok(blog.getId());
    }

    @Override
    public Result queryBlogOfFollow(Long max, Integer offset) {
        // 1.获取当前用户
        Long userId = UserHolder.getUser().getId();
        int safeOffset = offset == null || offset < 0 ? 0 : offset;
        long safeMax = max == null ? System.currentTimeMillis() : max;
        // 2.查询收件箱；若首次加载发现 Redis Feed 缺失或为空，从 tb_follow + tb_blog 自动回源重建
        String key = FEED_KEY + userId;
        if (safeOffset == 0) {
            Long card = stringRedisTemplate.opsForZSet().zCard(key);
            if (card == null || card == 0) {
                backfillFollowFeed(userId, key);
            }
        }
        Set<ZSetOperations.TypedTuple<String>> typedTuples = stringRedisTemplate.opsForZSet()
                .reverseRangeByScoreWithScores(key, 0, safeMax, safeOffset, 2);
        // 3.非空判断
        if(typedTuples == null || typedTuples.isEmpty()){
            return Result.ok();
        }
        // 4.解析数据：blogId minTime offset（同时间戳分页正确累加传入 offset）
        List<Long> ids = new ArrayList<>(typedTuples.size());
        long minTime = 0;
        int os = 1;
        for (ZSetOperations.TypedTuple<String> typedTuple : typedTuples) {
            if (typedTuple.getValue() == null || typedTuple.getScore() == null) {
                continue;
            }
            ids.add(Long.valueOf(typedTuple.getValue()));
            long time = typedTuple.getScore().longValue();
            if(time == minTime){
                os++;
            }else{
                minTime = time;
                os = 1;
            }
        }
        if (ids.isEmpty()) {
            return Result.ok();
        }
        os = (minTime == safeMax) ? safeOffset + os : os;

        // 5.根据id查询blog
        String idStr = StrUtil.join(",", ids);
        List<Blog> blogs = query().in("id", ids).last("ORDER BY FIELD(id," + idStr + ")").list();

        for (Blog blog : blogs) {
            // 5.1查询blog有关的用户
            queryBlogUser(blog);
            // 5.2查询blog是否被点赞
            isBlogLiked(blog);
        }

        // 6.封装并返回
        ScrollResult r = new ScrollResult();
        r.setList(blogs);
        r.setOffset(os);
        r.setMinTime(minTime);
        return Result.ok(r);
    }

    @Override
    public Result queryMyBlog(Integer current) {
        UserDTO user = UserHolder.getUser();
        return queryBlogByUserId(current, user.getId());
    }

    @Override
    public Result queryBlogByUserId(Integer current, Long userId) {
        int pageNum = current == null || current < 1 ? 1 : current;
        Page<Blog> page = query()
                .eq("user_id", userId)
                .orderByDesc("create_time")
                .orderByDesc("id")
                .page(new Page<>(pageNum, SystemConstants.MAX_PAGE_SIZE));
        List<Blog> records = page.getRecords();
        records.forEach(blog -> {
            queryBlogUser(blog);
            isBlogLiked(blog);
        });
        return Result.ok(records);
    }

    private void backfillFollowFeed(Long userId, String feedKey) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT b.id, b.create_time FROM tb_blog b "
                        + "INNER JOIN tb_follow f ON f.follow_user_id = b.user_id "
                        + "WHERE f.user_id = ? ORDER BY b.create_time DESC, b.id DESC LIMIT 50",
                userId);
        for (Map<String, Object> row : rows) {
            Object idObj = row.get("id");
            if (idObj == null) {
                continue;
            }
            long score = System.currentTimeMillis();
            Object ts = row.get("create_time");
            if (ts instanceof Timestamp t) {
                score = t.getTime();
            }
            stringRedisTemplate.opsForZSet().add(feedKey, idObj.toString(), score);
        }
    }

    @Override
    public Result queryBlogById(Long id) {
        //1.查询blog
        Blog blog = getById(id);
        if(blog == null){
            return Result.fail("笔记不存在！");
        }
        //2.查询blog有关的用户
        queryBlogUser(blog);
        //3.查询blog是否被点赞
        isBlogLiked(blog);
        return Result.ok(blog);
    }

    private void isBlogLiked(Blog blog) {
        // 1.获取登录用户
        UserDTO user = UserHolder.getUser();
        if(user == null){
            //用户未登录，无需查询是否点赞
            return;
        }
        Long userId = user.getId();
        // 2.判断当前登录用户是否已经点赞
        String key = BLOG_LIKED_KEY + blog.getId();
        Double score = stringRedisTemplate.opsForZSet().score(key, userId.toString());
        blog.setIsLike(score != null);
    }

    private void queryBlogUser(Blog blog){
        Long userId = blog.getUserId();
        User user = userService.getById(userId);
        if (user == null) {
            return;
        }
        blog.setName(user.getNickName());
        blog.setIcon(user.getIcon());
    }

}
